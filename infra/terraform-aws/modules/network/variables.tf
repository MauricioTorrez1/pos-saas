variable "name" {
  description = "Prefix of every resource name, such as pos-production."
  type        = string
}

variable "cidr_block" {
  description = "Address range of the VPC. A /16 leaves room for 16 subnets of /20."
  type        = string

  validation {
    condition     = can(cidrnetmask(var.cidr_block)) && endswith(var.cidr_block, "/16")
    error_message = "cidr_block must be a /16, such as 10.40.0.0/16."
  }
}
