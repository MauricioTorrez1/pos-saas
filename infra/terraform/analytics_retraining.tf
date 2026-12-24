# Weekly retraining of the demand forecast (F5-18, ADR 0124): a Cloud Run Job that trains every listed tenant
# and a Cloud Scheduler job that starts it once a week. Everything stays inside the always-free tier.
#
# The job reads the core through the pos_analytics role (read-only, with Row-Level Security). Its password lives
# only in Secret Manager: Terraform creates the empty secret and the owner adds the value with gcloud, so it
# never passes through the Terraform state.

locals {
  analytics_job_name = "pos-forecast-retrain"

  # The same Supavisor pooler as the core, with the read-only role (ADR 0119).
  analytics_source = "postgres://pos_analytics.${local.supabase_project_ref}@${local.supabase_pooler_host}:5432/postgres?sslmode=require"

  analytics_artifacts_mount = "/artifacts"
}

# --- Image registry -------------------------------------------------------------------------------------

# Its own repository, so the core's cleanup policy and the analytics one never delete each other's images.
# Only the latest image stays (about 210 MB compressed): the 0.5 GB free storage is shared with the core images.
resource "google_artifact_registry_repository" "analytics" {
  repository_id = "pos-analytics"
  location      = var.gcp_region
  format        = "DOCKER"
  description   = "Images of the analytics service; the weekly retraining job runs the api target."

  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-latest-one"
    action = "KEEP"
    most_recent_versions {
      keep_count = 1
    }
  }

  cleanup_policies {
    id     = "delete-older-than-a-week"
    action = "DELETE"
    condition {
      tag_state  = "ANY"
      older_than = "604800s"
    }
  }

  depends_on = [google_project_service.required]
}

# --- Artifact bucket ------------------------------------------------------------------------------------

# Standard storage in us-east1 is part of the always-free 5 GB. Each run writes a few MB per tenant, and old
# versions go away after the retention period, so the bucket stays far below that.
resource "google_storage_bucket" "forecast_artifacts" {
  name                        = "${var.gcp_project_id}-forecast-artifacts"
  location                    = var.gcp_region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  lifecycle_rule {
    condition {
      age = var.forecast_artifact_retention_days
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.required]
}

# --- Secret ---------------------------------------------------------------------------------------------

# Only the container: the value is added by the owner (docs/despliegue-en-la-nube.md), so it is never in state.
# It is the third active secret version of the six the free tier covers.
resource "google_secret_manager_secret" "analytics_db_password" {
  secret_id = "analytics-db-password"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

# --- Identities -----------------------------------------------------------------------------------------

# Identity of the running job: it reads its one secret and writes to its one bucket, nothing else.
resource "google_service_account" "analytics_job" {
  account_id   = "pos-analytics-job"
  display_name = "Weekly forecast retraining"
}

resource "google_secret_manager_secret_iam_member" "analytics_job_reads_db_password" {
  secret_id = google_secret_manager_secret.analytics_db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.analytics_job.member
}

resource "google_storage_bucket_iam_member" "analytics_job_writes_artifacts" {
  bucket = google_storage_bucket.forecast_artifacts.name
  role   = "roles/storage.objectUser"
  member = google_service_account.analytics_job.member
}

# Identity of the scheduler: its only permission is starting this job.
resource "google_service_account" "analytics_scheduler" {
  account_id   = "pos-analytics-scheduler"
  display_name = "Starts the weekly forecast retraining"
}

# --- Job and schedule -----------------------------------------------------------------------------------

# Nothing runs until the owner has pushed an image and set the secret (retrain_enabled = true).
resource "google_cloud_run_v2_job" "forecast_retrain" {
  count = var.retrain_enabled ? 1 : 0

  name                = local.analytics_job_name
  location            = var.gcp_region
  deletion_protection = false

  template {
    task_count = 1

    template {
      service_account       = google_service_account.analytics_job.email
      execution_environment = "EXECUTION_ENVIRONMENT_GEN2"
      timeout               = "1800s"
      max_retries           = 1

      containers {
        image   = var.analytics_job_image
        command = ["pos-forecast"]
        args    = ["retrain"]

        resources {
          limits = {
            cpu    = "1"
            memory = "2Gi"
          }
        }

        env {
          name  = "RETRAIN_TENANTS"
          value = join(",", var.retrain_tenant_ids)
        }

        env {
          name  = "ANALYTICS_SOURCE"
          value = local.analytics_source
        }

        env {
          name  = "ANALYTICS_FORECAST_DIR"
          value = local.analytics_artifacts_mount
        }

        env {
          name = "ANALYTICS_DB_PASSWORD"
          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.analytics_db_password.secret_id
              version = "latest"
            }
          }
        }

        volume_mounts {
          name       = "forecast-artifacts"
          mount_path = local.analytics_artifacts_mount
        }
      }

      volumes {
        name = "forecast-artifacts"
        gcs {
          bucket    = google_storage_bucket.forecast_artifacts.name
          read_only = false
          # The image runs as the unprivileged user app (uid 10001), which must own what it writes.
          mount_options = ["uid=10001", "gid=10001"]
        }
      }
    }
  }

  lifecycle {
    # Once the analytics API is deployed, the Deploy analytics workflow moves the job to each new image: the
    # repository keeps only one, so the job's old tag would disappear (ADR 0133). analytics_job_image then only
    # names the first image.
    ignore_changes = [
      template[0].template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.analytics_job_reads_db_password,
    google_storage_bucket_iam_member.analytics_job_writes_artifacts,
  ]
}

resource "google_cloud_run_v2_job_iam_member" "scheduler_runs_retrain" {
  count = var.retrain_enabled ? 1 : 0

  name     = google_cloud_run_v2_job.forecast_retrain[0].name
  location = google_cloud_run_v2_job.forecast_retrain[0].location
  role     = "roles/run.invoker"
  member   = google_service_account.analytics_scheduler.member
}

# One of the three free Cloud Scheduler jobs of the billing account.
resource "google_cloud_scheduler_job" "forecast_retrain_weekly" {
  count = var.retrain_enabled ? 1 : 0

  name             = "${local.analytics_job_name}-weekly"
  region           = var.gcp_region
  description      = "Starts the weekly forecast retraining (ADR 0124)."
  schedule         = var.retrain_schedule
  time_zone        = "America/Mexico_City"
  attempt_deadline = "60s"

  retry_config {
    retry_count = 1
  }

  http_target {
    http_method = "POST"
    uri         = "https://run.googleapis.com/v2/projects/${var.gcp_project_id}/locations/${var.gcp_region}/jobs/${local.analytics_job_name}:run"

    oauth_token {
      service_account_email = google_service_account.analytics_scheduler.email
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.scheduler_runs_retrain]
}

check "retraining_has_what_it_needs" {
  assert {
    condition     = !var.retrain_enabled || (var.analytics_job_image != "" && length(var.retrain_tenant_ids) > 0)
    error_message = "retrain_enabled needs analytics_job_image and at least one entry in retrain_tenant_ids."
  }
}
