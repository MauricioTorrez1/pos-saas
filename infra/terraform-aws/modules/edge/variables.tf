variable "name" {
  description = "Name of the load balancer and its security group."
  type        = string
}

variable "vpc_id" {
  description = "VPC of the load balancer."
  type        = string
}

variable "vpc_cidr_block" {
  description = "Range of the VPC, where the tasks are."
  type        = string
}

variable "subnet_ids" {
  description = "Public subnets, in two zones."
  type        = list(string)
}

variable "host_names" {
  description = "Names the certificate covers; the first is its main name. Example: api.example.mx and panel.example.mx."
  type        = list(string)

  validation {
    condition     = length(var.host_names) >= 1
    error_message = "host_names needs at least one name."
  }
}
