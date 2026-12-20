# Count fixed markers only. No payment, SMS or customer data in metric dimensions.
locals {
  application_review_signals = {
    PawaPayCallbackUnauthorized = "PAWAPAY_CALLBACK_UNAUTHORIZED"
    FieldSmsReview              = "FIELD_SMS_REVIEW"
  }
}

resource "aws_cloudwatch_log_metric_filter" "application_review" {
  for_each       = local.application_review_signals
  name           = "${local.name_prefix}-${each.key}"
  log_group_name = aws_cloudwatch_log_group.ecs_app.name
  pattern        = "\"${each.value}\""

  metric_transformation {
    name          = each.key
    namespace     = "${var.project_name}/${var.environment}/Operations"
    value         = "1"
    default_value = 0
    unit          = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "application_review" {
  for_each            = local.application_review_signals
  alarm_name          = "${local.name_prefix}-${each.key}"
  alarm_description   = "Review ${each.value} in the API logs. Check the payment review queue or SMS audit before acting."
  namespace           = aws_cloudwatch_log_metric_filter.application_review[each.key].metric_transformation[0].namespace
  metric_name         = each.key
  unit                = "Count"
  statistic           = "Sum"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  period              = 300
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
