# RDS for PostgreSQL 17 with RLS kept as is (ADR 0168). Same major version as Supabase, so the backups of
# infra/backup restore without changes: pg_dump 17 writes settings, such as transaction_timeout, that a 16 server
# rejects. The master password is generated and rotated by RDS in Secrets Manager (manage_master_user_password),
# so it never passes through the Terraform state or a variable.

resource "aws_db_subnet_group" "main" {
  name       = var.name
  subnet_ids = var.subnet_ids

  tags = { Name = var.name }
}

resource "aws_db_parameter_group" "main" {
  name   = "${var.name}-pg17"
  family = "postgres17"

  # Every connection must use TLS, as with the Supabase pooler (sslmode=require).
  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  # Statements slower than one second go to the log, to find the queries that need an index.
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
}

resource "aws_security_group" "database" {
  name        = "${var.name}-database"
  description = "PostgreSQL, reachable only from the tasks that carry the client security group."
  vpc_id      = var.vpc_id

  tags = { Name = "${var.name}-database" }
}

resource "aws_vpc_security_group_ingress_rule" "from_clients" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL from the core, the analytics API, migrations and backups."
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = var.client_security_group_id
}

resource "aws_db_instance" "main" {
  identifier     = var.name
  engine         = "postgres"
  engine_version = "17"
  instance_class = var.instance_class

  # The owner of the tables, like postgres in Supabase. The core connects as pos_app, without BYPASSRLS.
  db_name                     = "postgres"
  username                    = var.master_username
  manage_master_user_password = true

  storage_type          = "gp3"
  allocated_storage     = var.allocated_storage_gb
  max_allocated_storage = var.max_allocated_storage_gb
  storage_encrypted     = true

  multi_az               = var.multi_az
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.main.name

  # Point-in-time recovery inside the retention window, on top of the daily encrypted dump (ADR 0083).
  backup_retention_period  = var.backup_retention_days
  backup_window            = "08:00-08:30"
  maintenance_window       = "sun:09:00-sun:09:30"
  copy_tags_to_snapshot    = true
  delete_automated_backups = false

  auto_minor_version_upgrade  = true
  allow_major_version_upgrade = false

  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${var.name}-final"

  enabled_cloudwatch_logs_exports = ["postgresql"]

  tags = { Name = var.name }
}
