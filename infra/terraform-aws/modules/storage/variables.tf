variable "bucket_name" {
  description = "Globally unique name of the bucket."
  type        = string
}

variable "versioning" {
  description = "Keeps overwritten or deleted objects for seven days, so a mistake can be undone."
  type        = bool
}

variable "expiration_days_by_prefix" {
  description = "Days after which objects under each prefix are deleted, such as { \"daily/\" = 30 }. Empty keeps everything."
  type        = map(number)
}
