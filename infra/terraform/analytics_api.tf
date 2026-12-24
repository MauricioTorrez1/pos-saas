# The analytics API (services/analytics, FastAPI) as a private Cloud Run service (F5-19, ADR 0133). It answers the
# panel's «Análisis» screen and its paper catalogs, scales to zero like the core and the panel, and shares their
# free tier.
#
# It reuses what the weekly retraining (ADR 0124) already created: the same image and repository, the same
# read-only database role and its secret, and the same bucket, mounted read-only. So it adds no secret version and
# no stored image. Nothing is created until analytics_api_enabled is true (docs/despliegue-en-la-nube.md, step 23).
#
# Nobody on the internet can call it: Cloud Run lets through only the panel's service account (and the deployer,
# for its smoke test). The panel signs each call with an ID token of its own identity in X-Serverless-Authorization
# and keeps the owner's token in Authorization, which the service still checks against the core's GET /me.

locals {
  analytics_api_port = 8000
}

# --- Identity -------------------------------------------------------------------------------------------

# Identity of the running API: it reads the database password and the forecast bucket, and writes nothing.
resource "google_service_account" "analytics_api" {
  account_id   = "pos-analytics-api"
  display_name = "POS analytics API (Cloud Run runtime)"
  description  = "Runs the analytics API. Reads the analytics-db-password secret and the forecast bucket only."

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "analytics_api_reads_db_password" {
  secret_id = google_secret_manager_secret.analytics_db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.analytics_api.member
}

# objectViewer, not objectUser: the API only reads what the retraining job wrote.
resource "google_storage_bucket_iam_member" "analytics_api_reads_artifacts" {
  bucket = google_storage_bucket.forecast_artifacts.name
  role   = "roles/storage.objectViewer"
  member = google_service_account.analytics_api.member
}

# The Deploy analytics workflow pushes to the shared analytics repository and rolls out both consumers of the image.
resource "google_artifact_registry_repository_iam_member" "deployer_writes_analytics_images" {
  repository = google_artifact_registry_repository.analytics.name
  location   = google_artifact_registry_repository.analytics.location
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

resource "google_service_account_iam_member" "deployer_acts_as_analytics_api" {
  service_account_id = google_service_account.analytics_api.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

# The repository keeps one image, so a new API image would delete the one the job runs: the workflow moves the job
# to the same image, which needs acting as the job's identity.
resource "google_service_account_iam_member" "deployer_acts_as_analytics_job" {
  count = var.analytics_api_enabled && var.retrain_enabled ? 1 : 0

  service_account_id = google_service_account.analytics_job.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

resource "google_cloud_run_v2_job_iam_member" "deployer_updates_retrain" {
  count = var.analytics_api_enabled && var.retrain_enabled ? 1 : 0

  name     = google_cloud_run_v2_job.forecast_retrain[0].name
  location = google_cloud_run_v2_job.forecast_retrain[0].location
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

# --- Service --------------------------------------------------------------------------------------------

resource "google_cloud_run_v2_service" "analytics_api" {
  count = var.analytics_api_enabled ? 1 : 0

  name     = var.analytics_api_service_name
  location = var.gcp_region
  # The panel calls it over the run.app address, not from a VPC, so ingress stays open and IAM is the gate.
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true

  template {
    service_account = google_service_account.analytics_api.email
    # The Cloud Storage volume needs the second-generation environment.
    execution_environment = "EXECUTION_ENVIRONMENT_GEN2"
    # One owner opens «Análisis» at a time; a few requests per instance keep the memory of each model load bounded.
    max_instance_request_concurrency = 8
    # Explaining slow movers may call the Claude API, and a paper catalog takes up to three minutes (E1-53).
    timeout = "180s"

    scaling {
      min_instance_count = 0
      max_instance_count = var.analytics_api_max_instances
    }

    containers {
      image = var.analytics_job_image

      ports {
        container_port = local.analytics_api_port
      }

      resources {
        limits = {
          cpu    = "1"
          memory = var.analytics_api_memory
        }
        # CPU only while a request is being served, as in the core and the panel.
        cpu_idle          = true
        startup_cpu_boost = true
      }

      # Who answers for the owner's token (ADR 0042).
      env {
        name  = "ANALYTICS_CORE_API_URL"
        value = google_cloud_run_v2_service.core.uri
      }

      # The core's PostgreSQL through the read-only pos_analytics role, as the retraining job reads it (ADR 0119).
      env {
        name  = "ANALYTICS_SOURCE"
        value = local.analytics_source
      }

      env {
        name  = "ANALYTICS_FORECAST_DIR"
        value = local.analytics_artifacts_mount
      }

      # The same secret and version as the job: no new active version in Secret Manager.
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

      # Uvicorn is ready once /health answers; it touches neither the database nor the bucket.
      startup_probe {
        initial_delay_seconds = 0
        period_seconds        = 2
        timeout_seconds       = 2
        failure_threshold     = 30
        http_get {
          path = "/health"
          port = local.analytics_api_port
        }
      }
    }

    volumes {
      name = "forecast-artifacts"
      gcs {
        bucket    = google_storage_bucket.forecast_artifacts.name
        read_only = true
        # The image runs as the unprivileged user app (uid 10001), like the job that wrote the files.
        mount_options = ["uid=10001", "gid=10001"]
      }
    }
  }

  lifecycle {
    # The Deploy analytics workflow rolls out each new image; Terraform owns everything else of the service.
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]

    precondition {
      condition     = var.analytics_job_image != ""
      error_message = "analytics_api_enabled needs analytics_job_image: the first revision runs the image pushed in step 19."
    }
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.analytics_api_reads_db_password,
    google_storage_bucket_iam_member.analytics_api_reads_artifacts,
  ]
}

# Only the panel may call the API. No allUsers member: a stranger gets 403 from Cloud Run before Python runs.
resource "google_cloud_run_v2_service_iam_member" "web_invokes_analytics_api" {
  count = var.analytics_api_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.analytics_api[0].name
  location = google_cloud_run_v2_service.analytics_api[0].location
  role     = "roles/run.invoker"
  member   = google_service_account.web_runtime.member
}

# The deployer rolls out revisions of this service and calls /health after each one.
resource "google_cloud_run_v2_service_iam_member" "deployer_deploys_analytics_api" {
  count = var.analytics_api_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.analytics_api[0].name
  location = google_cloud_run_v2_service.analytics_api[0].location
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}

resource "google_cloud_run_v2_service_iam_member" "deployer_invokes_analytics_api" {
  count = var.analytics_api_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.analytics_api[0].name
  location = google_cloud_run_v2_service.analytics_api[0].location
  role     = "roles/run.invoker"
  member   = google_service_account.deployer.member
}

check "analytics_api_has_one_address" {
  assert {
    condition     = !(var.analytics_api_enabled && var.panel_analytics_api_url != "")
    error_message = "With analytics_api_enabled the panel uses the new service; leave panel_analytics_api_url empty."
  }
}
