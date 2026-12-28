variable "name" {
  description = "Identifier of the instance and prefix of its group names."
  type        = string
}

variable "vpc_id" {
  description = "VPC of the database."
  type        = string
}

variable "subnet_ids" {
  description = "Private subnets, in at least two zones."
  type        = list(string)
}

variable "client_security_group_id" {
  description = "Security group of every task allowed to open a connection."
  type        = string
}

variable "instance_class" {
  description = "Size of the instance, such as db.t4g.micro (small), db.t4g.medium (medium) or db.m7g.large (large)."
  type        = string
}

variable "master_username" {
  description = "Owner of the tables. Its password is managed by RDS in Secrets Manager."
  type        = string
}

variable "allocated_storage_gb" {
  description = "Starting size of the disk in GB."
  type        = number
}

variable "max_allocated_storage_gb" {
  description = "Ceiling of storage autoscaling in GB."
  type        = number
}

variable "multi_az" {
  description = "Keeps a standby in a second zone. Doubles the cost of the instance and its disk."
  type        = bool
}

variable "backup_retention_days" {
  description = "Days of point-in-time recovery."
  type        = number

  validation {
    condition     = var.backup_retention_days >= 1 && var.backup_retention_days <= 35
    error_message = "backup_retention_days must be between 1 and 35."
  }
}
