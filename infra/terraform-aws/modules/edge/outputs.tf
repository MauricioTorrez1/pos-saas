output "https_listener_arn" {
  description = "HTTPS listener where each public service adds its host-name rule."
  value       = aws_lb_listener.https.arn
}

output "security_group_id" {
  description = "Security group of the load balancer, the only caller of the public services."
  value       = aws_security_group.load_balancer.id
}

output "dns_name" {
  description = "Name the Cloudflare CNAME records of the core and the panel point to."
  value       = aws_lb.main.dns_name
}

output "arn_suffix" {
  description = "Suffix of the load balancer for the CloudWatch alarms."
  value       = aws_lb.main.arn_suffix
}

output "certificate_validation_records" {
  description = "CNAME records that prove to ACM that the owner controls each name."
  value = {
    for option in aws_acm_certificate.main.domain_validation_options : option.domain_name => {
      name  = option.resource_record_name
      type  = option.resource_record_type
      value = option.resource_record_value
    }
  }
}
