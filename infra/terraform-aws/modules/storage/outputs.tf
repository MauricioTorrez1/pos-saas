output "bucket_name" {
  description = "Name of the bucket."
  value       = aws_s3_bucket.main.id
}

output "bucket_arn" {
  description = "ARN of the bucket, for the IAM policies of the tasks."
  value       = aws_s3_bucket.main.arn
}
