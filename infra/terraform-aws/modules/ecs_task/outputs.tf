output "task_definition_arn" {
  description = "ARN of the task definition revision Terraform created."
  value       = aws_ecs_task_definition.main.arn
}

output "family" {
  description = "Family of the task definition, also the name of its container."
  value       = aws_ecs_task_definition.main.family
}

output "execution_role_arn" {
  description = "Role ECS uses to start the task."
  value       = aws_iam_role.execution.arn
}

output "task_role_arn" {
  description = "Role of the running code."
  value       = aws_iam_role.task.arn
}
