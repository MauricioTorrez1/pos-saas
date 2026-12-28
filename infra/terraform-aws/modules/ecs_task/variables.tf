variable "family" {
  description = "Name of the task definition, its container, its roles and its log group."
  type        = string
}

variable "region" {
  description = "Region of the log group."
  type        = string
}

variable "image" {
  description = "Container image with its tag or digest. The Deploy workflow replaces it on every release."
  type        = string
}

variable "command" {
  description = "Command that replaces the image's own, or empty to keep it."
  type        = list(string)
}

variable "cpu" {
  description = "CPU units of the task: 256 = 0.25 vCPU, 1024 = 1 vCPU."
  type        = number
}

variable "memory" {
  description = "Memory of the task in MiB; must be a valid pair with cpu."
  type        = number
}

variable "container_port" {
  description = "Port the container listens on, or null for a task that serves nothing."
  type        = number
}

variable "environment" {
  description = "Plain variables of the container. Never a password: those go in secrets."
  type        = map(string)
}

variable "secrets" {
  description = "Variables read from Secrets Manager at start: name => ARN, or ARN:json-key:: for one key."
  type        = map(string)
}

variable "task_policy_json" {
  description = "IAM policy of the running code, or null for none."
  type        = string
}

variable "efs_volume" {
  description = "An EFS file system mounted in the container, or null."
  type = object({
    file_system_id = string
    container_path = string
    read_only      = bool
  })
}

variable "log_retention_days" {
  description = "Days the logs are kept."
  type        = number
}

variable "execute_command_enabled" {
  description = "Lets the task role open ECS Exec sessions, for the owner's port forward to the database."
  type        = bool
  default     = false
}
