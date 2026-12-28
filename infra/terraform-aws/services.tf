# The three services of Cloud Run as ECS Fargate services, and the jobs as one-off or scheduled tasks (ADR 0168).
# Same images, ports, health paths and variables as infra/terraform, so the code does not change with the cloud.

locals {
  core_environment = merge(
    {
      SPRING_PROFILES_ACTIVE = "prod"
      CORE_ENVIRONMENT       = var.environment
      CORE_DB_URL            = local.core_db_url
      CORE_DB_USER           = "pos_app"
      # Supabase Auth stays the only issuer the core trusts (ADR 0115, ADR 0168).
      CORE_AUTH_PROVIDER   = "supabase"
      CORE_OIDC_ISSUER_URI = local.auth_issuer
      SUPABASE_URL         = local.supabase_url
      # The S3 bucket that replaces Supabase Storage once the core has its S3 photo store (ADR 0168, step P3).
      CORE_REPAIR_PHOTOS_S3_BUCKET = module.photos_bucket.bucket_name
      AWS_REGION                   = var.aws_region
    },
  )

  core_secrets = merge(
    { CORE_DB_PASSWORD = aws_secretsmanager_secret.app["core-db-password"].arn },
    var.core_invitations_enabled ? { SUPABASE_SECRET_KEY = aws_secretsmanager_secret.app["core-supabase-secret-key"].arn } : {},
    var.core_facturapi_enabled ? { FACTURAPI_API_KEY = aws_secretsmanager_secret.app["core-facturapi-api-key"].arn } : {},
    var.auth_http_hook_enabled ? { CORE_AUTH_HOOK_SECRET = aws_secretsmanager_secret.app["core-auth-hook-secret"].arn } : {},
  )

  web_environment = {
    PANEL_BASE_URL                 = local.panel_url
    PANEL_CORE_API_URL             = local.core_url
    PANEL_SUPABASE_URL             = local.supabase_url
    PANEL_SUPABASE_PUBLISHABLE_KEY = var.panel_supabase_publishable_key
    # The ALB appends the visitor's IP to X-Forwarded-For: one trusted hop, as Cloud Run's front end.
    PANEL_TRUSTED_PROXY_HOPS = "1"
    # Private inside the VPC: only the panel's security group reaches it, so no Cloud Run ID token (ADR 0133).
    PANEL_ANALYTICS_API_URL = local.analytics_url
  }

  web_secrets = merge(
    { PANEL_SESSION_SECRET = aws_secretsmanager_secret.app["panel-session-secret"].arn },
    var.panel_forward_ip_enabled ? { PANEL_SUPABASE_SECRET_KEY = aws_secretsmanager_secret.app["panel-supabase-secret-key"].arn } : {},
  )

  analytics_environment = {
    ANALYTICS_CORE_API_URL = local.core_url
    ANALYTICS_SOURCE       = "postgres://pos_analytics@${module.database.address}:5432/postgres?sslmode=require"
    ANALYTICS_FORECAST_DIR = "/artifacts"
  }

  analytics_secrets = { ANALYTICS_DB_PASSWORD = aws_secretsmanager_secret.app["analytics-db-password"].arn }

  # RDS keeps the master secret as JSON; ECS reads one key of it with ARN:key::.
  master_password = "${module.database.master_secret_arn}:password::"
}

# --- Core -----------------------------------------------------------------------------------------------

data "aws_iam_policy_document" "core_task" {
  statement {
    sid       = "RepairPhotos"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${module.photos_bucket.bucket_arn}/*"]
  }
}

module "core_task" {
  source = "./modules/ecs_task"

  family             = "${local.name}-core"
  region             = var.aws_region
  image              = var.core_image
  command            = []
  cpu                = var.core_cpu
  memory             = var.core_memory
  container_port     = local.core_port
  environment        = local.core_environment
  secrets            = local.core_secrets
  task_policy_json   = data.aws_iam_policy_document.core_task.json
  efs_volume         = null
  log_retention_days = var.log_retention_days

  execute_command_enabled = var.operator_access_enabled
}

module "core_service" {
  source = "./modules/ecs_service"

  name                       = "${local.name}-core"
  cluster_arn                = aws_ecs_cluster.main.arn
  task_definition_arn        = module.core_task.task_definition_arn
  container_name             = module.core_task.family
  container_port             = local.core_port
  desired_count              = var.core_desired_count
  vpc_id                     = module.network.vpc_id
  vpc_cidr_block             = var.vpc_cidr_block
  subnet_ids                 = module.network.public_subnet_ids
  ingress_security_group_id  = module.edge.security_group_id
  extra_security_group_ids   = [aws_security_group.data_clients.id]
  health_check_path          = "/actuator/health/readiness"
  health_check_grace_seconds = 120
  discovery_namespace_id     = null
  execute_command_enabled    = var.operator_access_enabled

  load_balancer = {
    listener_arn = module.edge.https_listener_arn
    host_name    = var.core_host_name
    priority     = 10
  }
}

# --- Panel and self-invoicing portal --------------------------------------------------------------------

module "web_task" {
  source = "./modules/ecs_task"

  family             = "${local.name}-web"
  region             = var.aws_region
  image              = var.web_image
  command            = []
  cpu                = var.web_cpu
  memory             = var.web_memory
  container_port     = local.web_port
  environment        = local.web_environment
  secrets            = local.web_secrets
  task_policy_json   = null
  efs_volume         = null
  log_retention_days = var.log_retention_days
}

module "web_service" {
  source = "./modules/ecs_service"

  name                      = "${local.name}-web"
  cluster_arn               = aws_ecs_cluster.main.arn
  task_definition_arn       = module.web_task.task_definition_arn
  container_name            = module.web_task.family
  container_port            = local.web_port
  desired_count             = var.web_desired_count
  vpc_id                    = module.network.vpc_id
  vpc_cidr_block            = var.vpc_cidr_block
  subnet_ids                = module.network.public_subnet_ids
  ingress_security_group_id = module.edge.security_group_id
  extra_security_group_ids  = []
  # Every page needs a session or a form; robots.txt answers 200 without one.
  health_check_path          = "/robots.txt"
  health_check_grace_seconds = 60
  discovery_namespace_id     = null

  load_balancer = {
    listener_arn = module.edge.https_listener_arn
    host_name    = var.panel_host_name
    priority     = 20
  }
}

# --- Analytics API (private) ----------------------------------------------------------------------------

module "analytics_task" {
  source = "./modules/ecs_task"

  family             = "${local.name}-analytics"
  region             = var.aws_region
  image              = var.analytics_image
  command            = []
  cpu                = var.analytics_cpu
  memory             = var.analytics_memory
  container_port     = local.analytics_port
  environment        = local.analytics_environment
  secrets            = local.analytics_secrets
  task_policy_json   = null
  log_retention_days = var.log_retention_days

  efs_volume = {
    file_system_id = aws_efs_file_system.forecasts.id
    container_path = "/artifacts"
    read_only      = true
  }
}

module "analytics_service" {
  source = "./modules/ecs_service"

  # Cloud Map registers it as analytics.pos.internal, the address in PANEL_ANALYTICS_API_URL.
  name                       = "analytics"
  cluster_arn                = aws_ecs_cluster.main.arn
  task_definition_arn        = module.analytics_task.task_definition_arn
  container_name             = module.analytics_task.family
  container_port             = local.analytics_port
  desired_count              = var.analytics_desired_count
  vpc_id                     = module.network.vpc_id
  vpc_cidr_block             = var.vpc_cidr_block
  subnet_ids                 = module.network.public_subnet_ids
  ingress_security_group_id  = module.web_service.security_group_id
  extra_security_group_ids   = [aws_security_group.data_clients.id]
  load_balancer              = null
  health_check_path          = "/health"
  health_check_grace_seconds = 0
  discovery_namespace_id     = aws_service_discovery_private_dns_namespace.internal.id
}

# --- Jobs: migrations, daily dump, weekly retraining ----------------------------------------------------

# Jobs serve nothing: no inbound rule, outbound HTTPS and the VPC only.
resource "aws_security_group" "jobs" {
  name        = "${local.name}-jobs"
  description = "One-off and scheduled tasks: no inbound traffic."
  vpc_id      = module.network.vpc_id

  tags = { Name = "${local.name}-jobs" }
}

resource "aws_vpc_security_group_egress_rule" "jobs_https" {
  security_group_id = aws_security_group.jobs.id
  description       = "HTTPS to ECR, Secrets Manager, S3 and Supabase."
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "jobs_inside_vpc" {
  security_group_id = aws_security_group.jobs.id
  description       = "PostgreSQL and EFS inside the VPC."
  ip_protocol       = "-1"
  cidr_ipv4         = var.vpc_cidr_block
}

# Flyway as the owner of the tables, before each release (ADR 0083): the Deploy workflow runs it with
# `aws ecs run-task` because the database is not reachable from GitHub. The image is Flyway with the migrations
# copied in (services/core/src/main/resources/db/migration), built by the same workflow.
module "migrate_task" {
  source = "./modules/ecs_task"

  family         = "${local.name}-migrate"
  region         = var.aws_region
  image          = var.migrations_image
  command        = ["-url=jdbc:postgresql://${module.database.address}:5432/postgres?sslmode=require", "-user=pos_master", "-outputType=json", "migrate"]
  cpu            = 256
  memory         = 512
  container_port = null
  environment    = {}
  # Flyway reads its password from FLYWAY_PASSWORD; it never appears in the command or the logs.
  secrets            = { FLYWAY_PASSWORD = local.master_password }
  task_policy_json   = null
  efs_volume         = null
  log_retention_days = var.log_retention_days
}

data "aws_iam_policy_document" "backup_task" {
  statement {
    sid       = "WriteDumps"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${module.backups_bucket.bucket_arn}/daily/*", "${module.backups_bucket.bucket_arn}/monthly/*"]
  }
}

# The daily encrypted dump of ADR 0083, from inside the VPC: GitHub cannot reach the private database. Same image
# and format 2, with public from RDS and the accounts from Supabase, which keeps Auth. backup-to-s3.sh is the
# follow-up P4 of ADR 0168; until it exists backup_task_enabled stays false and the GitHub backup keeps running.
module "backup_task" {
  source = "./modules/ecs_task"

  family         = "${local.name}-backup"
  region         = var.aws_region
  image          = var.backup_tools_image
  command        = ["backup-to-s3.sh"]
  cpu            = 256
  memory         = 512
  container_port = null
  environment = {
    PGHOST              = module.database.address
    PGPORT              = "5432"
    PGDATABASE          = "postgres"
    PGUSER              = "pos_master"
    PGSSLMODE           = "require"
    AUTH_PGHOST         = var.supabase_pooler_host
    AUTH_PGUSER         = "postgres.${var.supabase_project_ref}"
    AUTH_PGSSLMODE      = "require"
    BACKUP_BUCKET       = module.backups_bucket.bucket_name
    AGE_RECIPIENTS_FILE = "/backup/age-recipients.txt"
    AWS_DEFAULT_REGION  = var.aws_region
  }
  secrets = {
    PGPASSWORD      = local.master_password
    AUTH_PGPASSWORD = aws_secretsmanager_secret.app["supabase-db-password"].arn
  }
  task_policy_json   = data.aws_iam_policy_document.backup_task.json
  efs_volume         = null
  log_retention_days = var.log_retention_days
}

module "retrain_task" {
  source = "./modules/ecs_task"

  family             = "${local.name}-retrain"
  region             = var.aws_region
  image              = var.analytics_image
  command            = ["pos-forecast", "retrain"]
  cpu                = var.analytics_cpu
  memory             = 1024
  container_port     = null
  environment        = merge(local.analytics_environment, { RETRAIN_TENANTS = join(",", var.retrain_tenant_ids) })
  secrets            = local.analytics_secrets
  task_policy_json   = null
  log_retention_days = var.log_retention_days

  efs_volume = {
    file_system_id = aws_efs_file_system.forecasts.id
    container_path = "/artifacts"
    read_only      = false
  }
}

# --- Schedules ------------------------------------------------------------------------------------------

data "aws_iam_policy_document" "assume_scheduler" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.current.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  name               = "${local.name}-scheduler"
  assume_role_policy = data.aws_iam_policy_document.assume_scheduler.json
}

locals {
  scheduled_tasks = {
    backup  = { task = module.backup_task, schedule = var.backup_schedule, enabled = var.backup_task_enabled }
    retrain = { task = module.retrain_task, schedule = var.retrain_schedule, enabled = length(var.retrain_tenant_ids) > 0 }
  }
  enabled_schedules = { for key, value in local.scheduled_tasks : key => value if value.enabled }
}

data "aws_iam_policy_document" "scheduler_runs_tasks" {
  statement {
    actions   = ["ecs:RunTask"]
    resources = [for value in values(local.scheduled_tasks) : "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${value.task.family}:*"]
  }

  statement {
    actions   = ["iam:PassRole"]
    resources = flatten([for value in values(local.scheduled_tasks) : [value.task.execution_role_arn, value.task.task_role_arn]])
  }
}

resource "aws_iam_role_policy" "scheduler_runs_tasks" {
  name   = "run-scheduled-tasks"
  role   = aws_iam_role.scheduler.id
  policy = data.aws_iam_policy_document.scheduler_runs_tasks.json
}

resource "aws_scheduler_schedule" "task" {
  for_each = local.enabled_schedules

  name                         = "${local.name}-${each.key}"
  schedule_expression          = each.value.schedule
  schedule_expression_timezone = "America/Mexico_City"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_ecs_cluster.main.arn
    role_arn = aws_iam_role.scheduler.arn

    ecs_parameters {
      # Without a revision: each run takes the newest one the Deploy workflow registered.
      task_definition_arn = "arn:aws:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${each.value.task.family}"
      launch_type         = "FARGATE"

      network_configuration {
        subnets          = module.network.public_subnet_ids
        security_groups  = [aws_security_group.jobs.id, aws_security_group.data_clients.id]
        assign_public_ip = true
      }
    }

    retry_policy {
      maximum_retry_attempts = 2
    }
  }
}
