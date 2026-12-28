# Alarms and the budget (ADR 0168). Logs go to CloudWatch through the awslogs driver of each task. Traces stay on
# OpenTelemetry: an OTLP endpoint (Grafana Cloud or an ADOT collector) is an environment variable of the tasks,
# added when the observability profile reaches production, not a resource here.

resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
}

resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  public_target_groups = {
    core = module.core_service.target_group_arn_suffix
    web  = module.web_service.target_group_arn_suffix
  }
}

# More than five 5xx answers of a service in five minutes: something broke after a release or in the database.
resource "aws_cloudwatch_metric_alarm" "target_5xx" {
  for_each = local.public_target_groups

  alarm_name          = "${local.name}-${each.key}-5xx"
  alarm_description   = "The ${each.key} answered more than five 5xx in five minutes."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HTTPCode_Target_5XX_Count"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 5
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  dimensions = {
    LoadBalancer = module.edge.arn_suffix
    TargetGroup  = each.value
  }
}

# No healthy task behind a public name for three minutes: the same signal as the hourly Uptime workflow, sooner.
resource "aws_cloudwatch_metric_alarm" "no_healthy_targets" {
  for_each = local.public_target_groups

  alarm_name          = "${local.name}-${each.key}-down"
  alarm_description   = "The ${each.key} has no healthy task."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Minimum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]

  dimensions = {
    LoadBalancer = module.edge.arn_suffix
    TargetGroup  = each.value
  }
}

resource "aws_cloudwatch_metric_alarm" "database_cpu" {
  alarm_name          = "${local.name}-database-cpu"
  alarm_description   = "The database used more than 80 % of its CPU for 15 minutes: time for the next size."
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 3
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = { DBInstanceIdentifier = module.database.identifier }
}

resource "aws_cloudwatch_metric_alarm" "database_storage" {
  alarm_name          = "${local.name}-database-storage"
  alarm_description   = "Less than 2 GB free on the database disk; autoscaling should have grown it."
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 2 * 1024 * 1024 * 1024
  comparison_operator = "LessThanThreshold"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  dimensions = { DBInstanceIdentifier = module.database.identifier }
}

# The safety net of ADR 0081, now with a real amount: warns at 80 % of the forecast and at 100 % of the spend.
resource "aws_budgets_budget" "monthly" {
  name         = "${local.name}-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  cost_filter {
    name   = "TagKeyValue"
    values = ["user:Project$pos-saas"]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
}
