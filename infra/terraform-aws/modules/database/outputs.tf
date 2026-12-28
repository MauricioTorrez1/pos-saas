output "address" {
  description = "Host name of the instance, for CORE_DB_URL and the restore."
  value       = aws_db_instance.main.address
}

output "identifier" {
  description = "Identifier of the instance, for the alarms."
  value       = aws_db_instance.main.identifier
}

output "master_secret_arn" {
  description = "Secret of the master user, created and rotated by RDS. Its JSON has username and password."
  value       = aws_db_instance.main.master_user_secret[0].secret_arn
}
