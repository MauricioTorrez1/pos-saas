# Shared pieces of the AWS target (ADR 0168): network, load balancer, database, buckets, image registry, cluster,
# secrets and the file system of the forecasts. The services that use them are in services.tf.

locals {
  name = "pos-${var.environment}"

  # Ports the containers listen on, as on Cloud Run.
  core_port      = 8080
  web_port       = 8080
  analytics_port = 8000

  core_url      = "https://${var.core_host_name}"
  panel_url     = "https://${var.panel_host_name}"
  supabase_url  = "https://${var.supabase_project_ref}.supabase.co"
  auth_issuer   = "${local.supabase_url}/auth/v1"
  analytics_url = "http://analytics.${aws_service_discovery_private_dns_namespace.internal.name}:${local.analytics_port}"

  # JDBC address of RDS for the core. Not a secret: the password travels apart, in CORE_DB_PASSWORD.
  core_db_url = "jdbc:postgresql://${module.database.address}:5432/postgres?sslmode=require"
}

data "aws_caller_identity" "current" {}

module "network" {
  source = "./modules/network"

  name       = local.name
  cidr_block = var.vpc_cidr_block
}

# Tasks that may open a connection to PostgreSQL or mount the forecasts: core, analytics, migrations, backups.
resource "aws_security_group" "data_clients" {
  name        = "${local.name}-data-clients"
  description = "Marks the tasks the database and the forecast file system accept."
  vpc_id      = module.network.vpc_id

  tags = { Name = "${local.name}-data-clients" }
}

module "edge" {
  source = "./modules/edge"

  name           = local.name
  vpc_id         = module.network.vpc_id
  vpc_cidr_block = var.vpc_cidr_block
  subnet_ids     = module.network.public_subnet_ids
  host_names     = [var.core_host_name, var.panel_host_name]
}

module "database" {
  source = "./modules/database"

  name                     = local.name
  vpc_id                   = module.network.vpc_id
  subnet_ids               = module.network.private_subnet_ids
  client_security_group_id = aws_security_group.data_clients.id
  instance_class           = var.db_instance_class
  master_username          = "pos_master"
  allocated_storage_gb     = var.db_allocated_storage_gb
  max_allocated_storage_gb = var.db_max_allocated_storage_gb
  multi_az                 = var.db_multi_az
  backup_retention_days    = var.db_backup_retention_days
}

# Replaces the R2 bucket of ADR 0081, with the same retention by prefix.
module "backups_bucket" {
  source = "./modules/storage"

  bucket_name = "${data.aws_caller_identity.current.account_id}-${local.name}-backups"
  versioning  = true
  expiration_days_by_prefix = {
    "daily/"   = var.backup_daily_retention_days
    "monthly/" = var.backup_monthly_retention_days
  }
}

# Replaces the repair-photos bucket of Supabase Storage (ADR 0164). Photos are evidence: nothing expires.
module "photos_bucket" {
  source = "./modules/storage"

  bucket_name               = "${data.aws_caller_identity.current.account_id}-${local.name}-repair-photos"
  versioning                = true
  expiration_days_by_prefix = {}
}

# --- Image registry -------------------------------------------------------------------------------------

resource "aws_ecr_repository" "app" {
  for_each = toset(["pos-core", "pos-web", "pos-analytics", "pos-migrations", "pos-backup-tools"])

  name                 = each.key
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "AES256"
  }
}

# The three newest images stay, as the cleanup policy of Artifact Registry in ADR 0081: enough to roll back.
resource "aws_ecr_lifecycle_policy" "app" {
  for_each = aws_ecr_repository.app

  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the three newest images."
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 3 }
      action       = { type = "expire" }
    }]
  })
}

# --- Cluster --------------------------------------------------------------------------------------------

resource "aws_ecs_cluster" "main" {
  name = local.name

  # Container Insights costs per metric; the alarms of monitoring.tf use the free metrics of ECS and the ALB.
  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

# Private names such as analytics.pos.internal, resolvable only inside the VPC.
resource "aws_service_discovery_private_dns_namespace" "internal" {
  name = "pos.internal"
  vpc  = module.network.vpc_id
}

# --- Secrets --------------------------------------------------------------------------------------------

# Created empty: the owner puts each value with the AWS CLI (docs/migrar-a-aws.md, step 6), so no value ever goes
# through a variable or the state. An ECS task refuses to start while a secret it names has no value, which is why
# the optional ones are named only once their *_enabled variable is true.
resource "aws_secretsmanager_secret" "app" {
  for_each = {
    core-db-password          = "Password of pos_app, the role of the core without BYPASSRLS (ADR 0035)."
    analytics-db-password     = "Password of pos_analytics, the read-only role of the analytics (ADR 0119)."
    core-supabase-secret-key  = "Supabase secret key of the core, for invitations and Auth administration (AUTH-05)."
    core-facturapi-api-key    = "Facturapi key of the core (F2-01)."
    core-auth-hook-secret     = "Standard Webhooks secret that signs the Supabase HTTP hook of the token (ADR 0168)."
    panel-session-secret      = "Secret that signs the panel sessions (ADR 0122)."
    panel-supabase-secret-key = "Supabase secret key of the panel, to forward the visitor's IP (ADR 0122)."
    supabase-db-password      = "Password of postgres in Supabase, for the daily dump of the accounts (ADR 0125)."
  }

  name                    = "${local.name}/${each.key}"
  description             = each.value
  recovery_window_in_days = 7
}

# --- Forecasts ------------------------------------------------------------------------------------------

# The retraining writes the forecast files and the analytics API reads them, as the Cloud Storage mount of
# ADR 0124. EFS is the shared file system Fargate can mount; a few MB cost cents.
resource "aws_efs_file_system" "forecasts" {
  encrypted        = true
  performance_mode = "generalPurpose"
  throughput_mode  = "elastic"

  tags = { Name = "${local.name}-forecasts" }
}

resource "aws_security_group" "forecasts" {
  name        = "${local.name}-forecasts"
  description = "NFS of the forecast file system, only from the data clients."
  vpc_id      = module.network.vpc_id

  tags = { Name = "${local.name}-forecasts" }
}

resource "aws_vpc_security_group_ingress_rule" "forecasts_from_clients" {
  security_group_id            = aws_security_group.forecasts.id
  description                  = "NFS from the analytics API and its retraining."
  ip_protocol                  = "tcp"
  from_port                    = 2049
  to_port                      = 2049
  referenced_security_group_id = aws_security_group.data_clients.id
}

resource "aws_efs_mount_target" "forecasts" {
  count = length(module.network.public_subnet_ids)

  file_system_id  = aws_efs_file_system.forecasts.id
  subnet_id       = module.network.public_subnet_ids[count.index]
  security_groups = [aws_security_group.forecasts.id]
}
