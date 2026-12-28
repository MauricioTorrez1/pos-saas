output "load_balancer_dns_name" {
  description = "Target of the Cloudflare CNAME records of the core and the panel at cutover (docs/migrar-a-aws.md)."
  value       = module.edge.dns_name
}

output "certificate_validation_records" {
  description = "CNAME records to add in Cloudflare (DNS only, not proxied) so ACM issues the certificate."
  value       = module.edge.certificate_validation_records
}

output "database_address" {
  description = "Host of RDS for the restore (PGHOST)."
  value       = module.database.address
}

output "database_master_secret_arn" {
  description = "Secret with the master user and password, created by RDS. Read it with aws secretsmanager."
  value       = module.database.master_secret_arn
}

output "secret_arns" {
  description = "Secrets the owner fills with aws secretsmanager put-secret-value (docs/migrar-a-aws.md, step 6)."
  value       = { for key, secret in aws_secretsmanager_secret.app : key => secret.arn }
}

output "ecr_repository_urls" {
  description = "Where the Deploy workflow pushes each image."
  value       = { for key, repository in aws_ecr_repository.app : key => repository.repository_url }
}

output "deployer_role_arn" {
  description = "Role of the Deploy workflow (AWS_DEPLOY_ROLE_ARN in the production environment)."
  value       = aws_iam_role.deployer.arn
}

output "backups_bucket" {
  description = "Bucket of the encrypted dumps."
  value       = module.backups_bucket.bucket_name
}

output "photos_bucket" {
  description = "Bucket of the repair photos."
  value       = module.photos_bucket.bucket_name
}

output "migrate_task_family" {
  description = "Task the Deploy workflow and the runbook run with aws ecs run-task to migrate."
  value       = module.migrate_task.family
}

output "jobs_network" {
  description = "Subnets and security groups for aws ecs run-task of the migration or a restore."
  value = {
    subnets         = module.network.public_subnet_ids
    security_groups = [aws_security_group.jobs.id, aws_security_group.data_clients.id]
  }
}
