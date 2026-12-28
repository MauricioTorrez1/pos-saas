# Defaults are the small size of ADR 0168 (up to about 40 businesses). The medium and large sizes are in
# terraform.tfvars.example.

variable "aws_region" {
  description = "Region of everything. us-east-1: same region as the Supabase Auth project and the lowest prices."
  type        = string
  default     = "us-east-1"
}

variable "environment" {
  description = "Name of the environment, in tags and resource names: production or staging."
  type        = string
  default     = "production"

  validation {
    condition     = contains(["production", "staging"], var.environment)
    error_message = "environment must be production or staging."
  }
}

variable "vpc_cidr_block" {
  description = "Address range of the VPC."
  type        = string
  default     = "10.40.0.0/16"
}

variable "github_repository" {
  description = "owner/name of the repository whose Deploy workflow may push images and release."
  type        = string
  default     = "MauricioTorrez1/pos-saas"

  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use the owner/name form, for example MauricioTorrez1/pos-saas."
  }
}

variable "github_deploy_environment" {
  description = "GitHub environment with required reviewers; only its jobs may take the deploy role."
  type        = string
  default     = "production"
}

variable "core_host_name" {
  description = "Own domain of the core, such as api.example.mx. Registers must already point to it (ADR 0168)."
  type        = string
}

variable "panel_host_name" {
  description = "Own domain of the panel and the self-invoicing portal, such as panel.example.mx."
  type        = string
}

variable "supabase_project_ref" {
  description = "Reference of the Supabase project that keeps Auth (ADR 0168): the subdomain of <ref>.supabase.co."
  type        = string
}

variable "supabase_pooler_host" {
  description = "Session pooler host of the Supabase project (Supabase > Connect), for the dump of the accounts."
  type        = string
}

variable "panel_supabase_publishable_key" {
  description = "Publishable key of Supabase for the panel's browser (not a secret, as in infra/terraform)."
  type        = string
  default     = ""
}

variable "alert_email" {
  description = "Address that receives the alarms and the budget warnings. Confirm the subscription e-mail."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Monthly budget; a warning goes out at 80 % of the forecast and at 100 % of the actual spend."
  type        = number
  default     = 120
}

variable "log_retention_days" {
  description = "Days the logs of every task are kept."
  type        = number
  default     = 30
}

# --- Images ---------------------------------------------------------------------------------------------

variable "core_image" {
  description = "First image of the core; the Deploy workflow replaces it. Example: <account>.dkr.ecr.us-east-1.amazonaws.com/pos-core:<sha>."
  type        = string
}

variable "web_image" {
  description = "First image of the panel."
  type        = string
}

variable "analytics_image" {
  description = "Image of the analytics API and of its weekly retraining."
  type        = string
}

variable "migrations_image" {
  description = "Flyway 12.11 with the migrations copied into /flyway/sql, pushed to ECR by the Deploy workflow."
  type        = string
}

variable "backup_tools_image" {
  description = "Image of infra/backup (pg_dump 17 and age) pushed to ECR, for the daily dump task."
  type        = string
}

# --- Sizes ----------------------------------------------------------------------------------------------

variable "core_cpu" {
  description = "CPU units of each core task (1024 = 1 vCPU)."
  type        = number
  default     = 512
}

variable "core_memory" {
  description = "Memory of each core task in MiB."
  type        = number
  default     = 1024
}

variable "core_desired_count" {
  description = "Core tasks kept running."
  type        = number
  default     = 1
}

variable "web_cpu" {
  description = "CPU units of each panel task."
  type        = number
  default     = 256
}

variable "web_memory" {
  description = "Memory of each panel task in MiB."
  type        = number
  default     = 512
}

variable "web_desired_count" {
  description = "Panel tasks kept running."
  type        = number
  default     = 1
}

variable "analytics_cpu" {
  description = "CPU units of the analytics API and of the retraining task."
  type        = number
  default     = 256
}

variable "analytics_memory" {
  description = "Memory of the analytics API in MiB."
  type        = number
  default     = 512
}

variable "analytics_desired_count" {
  description = "Analytics API tasks kept running."
  type        = number
  default     = 1
}

variable "db_instance_class" {
  description = "RDS instance class."
  type        = string
  default     = "db.t4g.micro"
}

variable "db_allocated_storage_gb" {
  description = "Starting disk of the database in GB."
  type        = number
  default     = 20
}

variable "db_max_allocated_storage_gb" {
  description = "Ceiling of the database disk autoscaling in GB."
  type        = number
  default     = 100
}

variable "db_multi_az" {
  description = "Standby database in a second zone."
  type        = bool
  default     = false
}

variable "db_backup_retention_days" {
  description = "Days of point-in-time recovery of RDS."
  type        = number
  default     = 7
}

# --- Optional pieces, as in infra/terraform: on only once their secret has a value ---------------------

variable "core_invitations_enabled" {
  description = "Gives the core SUPABASE_SECRET_KEY for invitations (AUTH-05). Needs a value in its secret first."
  type        = bool
  default     = false
}

variable "core_facturapi_enabled" {
  description = "Gives the core FACTURAPI_API_KEY (F2-01). Needs a value in its secret first."
  type        = bool
  default     = false
}

variable "auth_http_hook_enabled" {
  description = "Gives the core the secret of the Supabase HTTP hook (ADR 0168). Needs a value in its secret first."
  type        = bool
  default     = false
}

variable "panel_forward_ip_enabled" {
  description = "Gives the panel PANEL_SUPABASE_SECRET_KEY to forward the visitor's IP (ADR 0122)."
  type        = bool
  default     = false
}

variable "operator_access_enabled" {
  description = "Allows ECS Exec into the core, for the owner's port forward to RDS during a restore. Off otherwise."
  type        = bool
  default     = false
}

variable "backup_task_enabled" {
  description = "Schedules the daily dump from inside the VPC. Needs backup-to-s3.sh (ADR 0168, P4) in the image."
  type        = bool
  default     = false
}

variable "retrain_tenant_ids" {
  description = "Businesses whose forecast is retrained every week (ADR 0124). Empty schedules nothing."
  type        = list(string)
  default     = []
}

variable "backup_schedule" {
  description = "When the daily dump runs, in the time zone of the store."
  type        = string
  default     = "cron(17 3 * * ? *)"
}

variable "retrain_schedule" {
  description = "When the weekly retraining runs, in the time zone of the store (ADR 0124)."
  type        = string
  default     = "cron(0 4 ? * MON *)"
}

variable "backup_daily_retention_days" {
  description = "Days a daily dump is kept, as in R2."
  type        = number
  default     = 30
}

variable "backup_monthly_retention_days" {
  description = "Days a monthly dump is kept, as in R2."
  type        = number
  default     = 365
}
