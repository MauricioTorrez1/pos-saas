output "name" {
  description = "Name of the ECS service."
  value       = aws_ecs_service.service.name
}

output "security_group_id" {
  description = "Security group of the tasks, to allow them into another service."
  value       = aws_security_group.service.id
}

output "target_group_arn_suffix" {
  description = "Suffix of the target group for the CloudWatch alarms, or null for an internal service."
  value       = local.public ? aws_lb_target_group.service[0].arn_suffix : null
}
