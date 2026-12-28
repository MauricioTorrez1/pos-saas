# A long-running Fargate service (ADR 0168): its security group, and either a target group behind the shared load
# balancer (public = a host name) or a private DNS name in Cloud Map (internal = only other tasks reach it).
# The Deploy workflow registers new task definition revisions; Terraform ignores which one runs, so an apply never
# rolls a release back. A failed deployment rolls itself back (circuit breaker), like the smoke test of ADR 0083.

locals {
  public = var.load_balancer != null
}

resource "aws_security_group" "service" {
  name        = "${var.name}-service"
  description = "Tasks of ${var.name}: inbound only on its port and only from the allowed source."
  vpc_id      = var.vpc_id

  tags = { Name = "${var.name}-service" }
}

resource "aws_vpc_security_group_ingress_rule" "from_source" {
  security_group_id            = aws_security_group.service.id
  description                  = "Traffic of ${var.name} from its only caller."
  ip_protocol                  = "tcp"
  from_port                    = var.container_port
  to_port                      = var.container_port
  referenced_security_group_id = var.ingress_security_group_id
}

# Outbound HTTPS to Supabase Auth, Facturapi, ECR and Secrets Manager, and PostgreSQL inside the VPC.
resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.service.id
  description       = "HTTPS to the managed services and the image registry."
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "inside_vpc" {
  security_group_id = aws_security_group.service.id
  description       = "PostgreSQL, EFS and the other services, only inside the VPC."
  ip_protocol       = "-1"
  cidr_ipv4         = var.vpc_cidr_block
}

resource "aws_lb_target_group" "service" {
  count = local.public ? 1 : 0

  name                 = var.name
  port                 = var.container_port
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30

  health_check {
    path                = var.health_check_path
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener_rule" "service" {
  count = local.public ? 1 : 0

  listener_arn = var.load_balancer.listener_arn
  priority     = var.load_balancer.priority

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.service[0].arn
  }

  condition {
    host_header {
      values = [var.load_balancer.host_name]
    }
  }
}

resource "aws_service_discovery_service" "service" {
  count = var.discovery_namespace_id == null ? 0 : 1

  name = var.name

  dns_config {
    namespace_id   = var.discovery_namespace_id
    routing_policy = "MULTIVALUE"

    dns_records {
      type = "A"
      ttl  = 10
    }
  }
}

resource "aws_ecs_service" "service" {
  name            = var.name
  cluster         = var.cluster_arn
  task_definition = var.task_definition_arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"

  # Only while the owner needs a port forward to the database (operator_access_enabled in the root).
  enable_execute_command = var.execute_command_enabled

  # A JVM needs time before /actuator/health/readiness answers; the load balancer waits for it.
  health_check_grace_period_seconds = local.public ? var.health_check_grace_seconds : null

  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = concat([aws_security_group.service.id], var.extra_security_group_ids)
    assign_public_ip = true
  }

  dynamic "load_balancer" {
    for_each = local.public ? [1] : []

    content {
      target_group_arn = aws_lb_target_group.service[0].arn
      container_name   = var.container_name
      container_port   = var.container_port
    }
  }

  dynamic "service_registries" {
    for_each = aws_service_discovery_service.service

    content {
      registry_arn = service_registries.value.arn
    }
  }

  lifecycle {
    ignore_changes = [task_definition]
  }

  depends_on = [aws_lb_listener_rule.service]
}
