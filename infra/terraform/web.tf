# The owner panel and the self-invoicing portal on Cloud Run (F0-20, F2-01, ADR 0130). Both are the same Next.js
# app (apps/web; the portal is its public /factura route), so one image and one service serve them. It scales to
# zero like the core and shares its free tier.
#
# Two applies, like the retraining job: the first creates the image repository and the empty secrets; once the
# owner added the session secret with gcloud, web_enabled = true creates the service (docs/despliegue-en-la-nube.md,
# step 22). Cloud Run refuses a revision whose secret has no version, which is why the order matters.

locals {
  # The deterministic address Cloud Run gives every service (https://<service>-<project number>.<region>.run.app).
  # Knowing it before the service exists lets one apply set PANEL_BASE_URL and the Supabase redirect list together.
  web_default_url = "https://${var.web_service_name}-${data.google_project.current.number}.${var.gcp_region}.run.app"

  # What people open: a custom domain once panel_url is set (ADR 0081), otherwise the run.app address.
  panel_public_url = var.panel_url != "" ? var.panel_url : (var.web_enabled ? local.web_default_url : "")

  # The analytics API of analytics_api.tf once it exists; otherwise an address the owner set by hand, or nothing.
  analytics_api_url = var.analytics_api_enabled ? google_cloud_run_v2_service.analytics_api[0].uri : var.panel_analytics_api_url

  web_plain_env = merge(
    {
      PANEL_BASE_URL                 = local.panel_public_url
      PANEL_CORE_API_URL             = google_cloud_run_v2_service.core.uri
      PANEL_SUPABASE_URL             = "https://${supabase_project.main.id}.supabase.co"
      PANEL_SUPABASE_PUBLISHABLE_KEY = var.panel_supabase_publishable_key
      # Cloud Run's front end appends the visitor's IP to X-Forwarded-For: one trusted hop.
      PANEL_TRUSTED_PROXY_HOPS = "1"
    },
    var.panel_turnstile_site_key != "" ? { PANEL_TURNSTILE_SITE_KEY = var.panel_turnstile_site_key } : {},
    # The analytics API behind «Análisis» and the paper catalogs (F5-19, E1-53). Without it those screens say they
    # are not configured. The private service of analytics_api.tf also needs the panel's ID token (ADR 0133).
    local.analytics_api_url != "" ? { PANEL_ANALYTICS_API_URL = local.analytics_api_url } : {},
    var.analytics_api_enabled ? { PANEL_ANALYTICS_CLOUD_RUN_AUTH = "true" } : {},
  )

  web_secret_env = merge(
    { PANEL_SESSION_SECRET = google_secret_manager_secret.panel_session_secret.secret_id },
    # Only once the owner added a version (step 22): it forwards each visitor's IP to Supabase (ADR 0122).
    var.panel_forward_ip_enabled ? { PANEL_SUPABASE_SECRET_KEY = google_secret_manager_secret.panel_supabase_secret_key.secret_id } : {},
  )
}

# --- Image registry -------------------------------------------------------------------------------------

# Its own repository, so no cleanup policy deletes another app's images. Only the latest image stays (about 60 MB
# compressed): the 0.5 GB free storage is shared with the core and analytics images.
resource "google_artifact_registry_repository" "web" {
  repository_id = "pos-web"
  location      = var.gcp_region
  format        = "DOCKER"
  description   = "Images of the panel and the self-invoicing portal, pushed by the Deploy web workflow."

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

resource "google_artifact_registry_repository_iam_member" "deployer_writes_web_images" {
  repository = google_artifact_registry_repository.web.name
  location   = google_artifact_registry_repository.web.location
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.deployer.member
}

# --- Identity and secrets -------------------------------------------------------------------------------

# Identity of the running panel. Its only permission is reading its own secrets: it never sees the database.
resource "google_service_account" "web_runtime" {
  account_id   = "pos-web-runtime"
  display_name = "POS panel (Cloud Run runtime)"
  description  = "Runs the panel and the self-invoicing portal. Reads only the secrets of the panel."

  depends_on = [google_project_service.required]
}

resource "google_service_account_iam_member" "deployer_acts_as_web_runtime" {
  service_account_id = google_service_account.web_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deployer.member
}

# The key that encrypts the session cookie. Terraform creates only the empty secret: the owner adds a random value
# with gcloud (step 22), so it never passes through the Terraform state.
resource "google_secret_manager_secret" "panel_session_secret" {
  secret_id = "panel-session-secret"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

# The Supabase secret key `panel`, used only to forward the visitor's IP (AUTH-04). Optional: its version would be
# the seventh active one, past the six of the free tier (ADR 0130).
resource "google_secret_manager_secret" "panel_supabase_secret_key" {
  secret_id = "panel-supabase-secret-key"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "web_reads_session_secret" {
  secret_id = google_secret_manager_secret.panel_session_secret.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.web_runtime.member
}

resource "google_secret_manager_secret_iam_member" "web_reads_supabase_secret_key" {
  secret_id = google_secret_manager_secret.panel_supabase_secret_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.web_runtime.member
}

# --- Service --------------------------------------------------------------------------------------------

resource "google_cloud_run_v2_service" "web" {
  count = var.web_enabled ? 1 : 0

  name                = var.web_service_name
  location            = var.gcp_region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true

  template {
    service_account                  = google_service_account.web_runtime.email
    max_instance_request_concurrency = 80
    timeout                          = "60s"

    scaling {
      min_instance_count = 0
      max_instance_count = var.web_max_instances
    }

    containers {
      image = var.web_initial_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = var.web_memory
        }
        # CPU only while a request is being served, as in the core: that keeps the panel inside the free tier.
        cpu_idle          = true
        startup_cpu_boost = true
      }

      dynamic "env" {
        for_each = local.web_plain_env
        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.web_secret_env
        content {
          name = env.key
          value_source {
            secret_key_ref {
              secret  = env.value
              version = "latest"
            }
          }
        }
      }

      # A Node server is ready once it listens; every page needs a session or a form, so a TCP check is enough.
      startup_probe {
        initial_delay_seconds = 0
        period_seconds        = 2
        timeout_seconds       = 2
        failure_threshold     = 15
        tcp_socket {
          port = 8080
        }
      }
    }
  }

  lifecycle {
    # The Deploy web workflow rolls out each new image; Terraform owns everything else of the service.
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]

    precondition {
      condition     = var.panel_supabase_publishable_key != ""
      error_message = "web_enabled needs panel_supabase_publishable_key (Supabase > Settings > API Keys)."
    }
  }

  depends_on = [
    google_project_service.required,
    google_secret_manager_secret_iam_member.web_reads_session_secret,
    google_secret_manager_secret_iam_member.web_reads_supabase_secret_key,
  ]
}

# Anyone may open the sign-in page and the portal; the panel checks its own sessions and the core its own tokens.
resource "google_cloud_run_v2_service_iam_member" "web_public_invoker" {
  count = var.web_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.web[0].name
  location = google_cloud_run_v2_service.web[0].location
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# The deployer may roll out revisions of the panel service, and of no other service but the core.
resource "google_cloud_run_v2_service_iam_member" "deployer_deploys_web" {
  count = var.web_enabled ? 1 : 0

  name     = google_cloud_run_v2_service.web[0].name
  location = google_cloud_run_v2_service.web[0].location
  role     = "roles/run.developer"
  member   = google_service_account.deployer.member
}
