# One Application Load Balancer shared by the core and the panel, split by host name (ADR 0168). TLS ends here with
# an ACM certificate validated by DNS records the owner adds in Cloudflare; plain HTTP only redirects to HTTPS.
# A request for any other host gets 404, so the run.app-style "any name works" never happens.

resource "aws_security_group" "load_balancer" {
  name        = "${var.name}-alb"
  description = "Public HTTPS and the redirect from HTTP."
  vpc_id      = var.vpc_id

  tags = { Name = "${var.name}-alb" }
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id = aws_security_group.load_balancer.id
  description       = "HTTPS from anywhere: registers, panel and portal."
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.load_balancer.id
  description       = "HTTP only to answer with a redirect to HTTPS."
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "to_tasks" {
  security_group_id = aws_security_group.load_balancer.id
  description       = "Forwarding and health checks to the tasks inside the VPC."
  ip_protocol       = "tcp"
  from_port         = 1024
  to_port           = 65535
  cidr_ipv4         = var.vpc_cidr_block
}

resource "aws_lb" "main" {
  name               = var.name
  load_balancer_type = "application"
  internal           = false
  security_groups    = [aws_security_group.load_balancer.id]
  subnets            = var.subnet_ids

  drop_invalid_header_fields = true
  enable_deletion_protection = true
  idle_timeout               = 60
}

resource "aws_acm_certificate" "main" {
  domain_name               = var.host_names[0]
  subject_alternative_names = slice(var.host_names, 1, length(var.host_names))
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Waits until the owner adds the CNAME records of output certificate_validation_records in Cloudflare
# (docs/migrar-a-aws.md, step 4). Apply the certificate alone first with -target, as the runbook says.
resource "aws_acm_certificate_validation" "main" {
  certificate_arn = aws_acm_certificate.main.arn

  timeouts {
    create = "2h"
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.main.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.main.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.main.certificate_arn

  default_action {
    type = "fixed-response"

    fixed_response {
      content_type = "text/plain"
      message_body = "Not found"
      status_code  = "404"
    }
  }
}
