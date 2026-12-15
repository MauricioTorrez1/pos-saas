# No provider block holds a credential. Each one reads it from the environment of whoever runs Terraform:
#   google     -> Application Default Credentials (gcloud auth application-default login)
#   supabase   -> SUPABASE_ACCESS_TOKEN
#   cloudflare -> CLOUDFLARE_API_TOKEN
provider "google" {
  project = var.gcp_project_id
  region  = var.gcp_region
  # With user credentials (ADC), APIs such as Billing Budgets bill their quota to a project, and gcloud's own client
  # project has them disabled. Billing the quota to this project, where gcp.tf enables them, makes the apply work
  # without a manual `gcloud auth application-default set-quota-project`.
  billing_project       = var.gcp_project_id
  user_project_override = true
}

provider "supabase" {}

provider "cloudflare" {}
