variable "name" {
  description = "Name of the service, its security group and its target group (32 characters at most)."
  type        = string

  validation {
    condition     = length(var.name) <= 32
    error_message = "name must have 32 characters or fewer: it also names the target group."
  }
}

variable "cluster_arn" {
  description = "ECS cluster of the service."
  type        = string
}

variable "task_definition_arn" {
  description = "First task definition; later releases come from the Deploy workflow."
  type        = string
}

variable "container_name" {
  description = "Container that receives the traffic (the family of the task definition)."
  type        = string
}

variable "container_port" {
  description = "Port of the container."
  type        = number
}

variable "desired_count" {
  description = "Tasks kept running. Two or more spread over both zones."
  type        = number
}

variable "vpc_id" {
  description = "VPC of the service."
  type        = string
}

variable "vpc_cidr_block" {
  description = "Range of the VPC, the only destination allowed besides HTTPS."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets of the tasks."
  type        = list(string)
}

variable "ingress_security_group_id" {
  description = "Only security group allowed to call the service: the load balancer, or the panel for an internal one."
  type        = string
}

variable "extra_security_group_ids" {
  description = "More security groups for the tasks, such as the one the database accepts."
  type        = list(string)
}

variable "load_balancer" {
  description = "Host-name rule on the shared HTTPS listener, or null for an internal service."
  type = object({
    listener_arn = string
    host_name    = string
    priority     = number
  })
}

variable "health_check_path" {
  description = "Path that answers 200 when a task can take traffic."
  type        = string
}

variable "health_check_grace_seconds" {
  description = "Seconds the load balancer waits after a task starts before its health counts."
  type        = number
}

variable "discovery_namespace_id" {
  description = "Cloud Map namespace for a private DNS name, or null for none."
  type        = string
}

variable "execute_command_enabled" {
  description = "Allows ECS Exec sessions into the tasks; the task definition must grant them too."
  type        = bool
  default     = false
}
