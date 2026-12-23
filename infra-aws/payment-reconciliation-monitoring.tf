# Reconciliation currently runs in the API scheduler, not the BullMQ worker.
# Count transitions into manual review, never payment IDs or provider payloads.
resource "aws_cloudwatch_log_metric_filter" "payment_review_required" {
  name           = "${local.name_prefix}-payment-review-required"
  log_group_name = aws_cloudwatch_log_group.ecs_app.name
  pattern        = "\"PAYMENT_REVIEW_REQUIRED\""

  metric_transformation {
    name          = "PaymentReviewRequired"
    namespace     = "${var.project_name}/${var.environment}/Payments"
    value         = "1"
    default_value = 0
    unit          = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "payment_review_required" {
  alarm_name          = "${local.name_prefix}-payment-review-required"
  alarm_description   = "New payment reconciliation review required. Super-admin: Payments > Paiements a revoir. Do not reissue a payment. OK means no new review event, NOT a resolved backlog. Runbook: docs/finance/payment-reconciliation-review.md"
  namespace           = aws_cloudwatch_log_metric_filter.payment_review_required.metric_transformation[0].namespace
  metric_name         = aws_cloudwatch_log_metric_filter.payment_review_required.metric_transformation[0].name
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  period              = 60
  statistic           = "Sum"
  unit                = "Count"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  # No OK email: silence in the logs does not resolve an outstanding review.
}
