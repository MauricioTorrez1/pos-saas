# Database connection of the core in Secret Manager. Cloud Run reads them at start as environment variables.
# The free tier covers 6 active secret versions: these 2, 1 for invitations (AUTH-05), 1 for Facturapi, 1 for the
# analytics job and 1 for the panel session (web.tf). The optional panel key of web.tf would be the seventh.
#
# The values pass through the Terraform state, which is why the state never goes to Git and, when remote,
# lives in a private bucket with versioning (README.md).

resource "google_secret_manager_secret" "core_db_url" {
  secret_id = "core-db-url"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret" "core_db_password" {
  secret_id = "core-db-password"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "core_db_url" {
  secret      = google_secret_manager_secret.core_db_url.id
  secret_data = local.core_db_url
}

resource "google_secret_manager_secret_version" "core_db_password" {
  secret      = google_secret_manager_secret.core_db_password.id
  secret_data = random_password.app.result
}

# Read access per secret, not per project: the runtime account cannot list or read any other secret.
resource "google_secret_manager_secret_iam_member" "runtime_reads_db_url" {
  secret_id = google_secret_manager_secret.core_db_url.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.core_runtime.member
}

resource "google_secret_manager_secret_iam_member" "runtime_reads_db_password" {
  secret_id = google_secret_manager_secret.core_db_password.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.core_runtime.member
}

# The Supabase secret key the core uses to invite and remove panel accounts (AUTH-05, ADR 0122). Terraform creates
# only the empty secret: the owner adds the value with gcloud (docs/despliegue-en-la-nube.md, step 20), so the key
# never passes through the Terraform state. Cloud Run reads it once core_invitations_enabled is true.
resource "google_secret_manager_secret" "core_supabase_secret_key" {
  secret_id = "core-supabase-secret-key"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "runtime_reads_supabase_secret_key" {
  secret_id = google_secret_manager_secret.core_supabase_secret_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.core_runtime.member
}

# The Facturapi key of the core (F2-01, ADR 0130). Only the TEST key (sk_test_...) goes here until the accountant
# reviews the invoices; the owner adds it with gcloud (step 22), so it never passes through the Terraform state.
resource "google_secret_manager_secret" "core_facturapi_api_key" {
  secret_id = "core-facturapi-api-key"

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "runtime_reads_facturapi_api_key" {
  secret_id = google_secret_manager_secret.core_facturapi_api_key.id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.core_runtime.member
}
