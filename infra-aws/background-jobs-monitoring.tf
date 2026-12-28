resource "aws_cloudwatch_metric_alarm" "jobs_heartbeat" {
  count               = var.enable_background_jobs_infra && var.background_jobs_desired_count > 0 ? 1 : 0
  alarm_name          = "${local.jobs_name}-heartbeat-missing"
  namespace           = "Zwanga/BackgroundJobs"
  metric_name         = "Heartbeat"
  dimensions          = { Service = "background-jobs", Environment = var.environment }
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 5
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}
resource "aws_cloudwatch_metric_alarm" "jobs_backlog" {
  for_each            = var.enable_background_jobs_infra && var.background_jobs_desired_count > 0 ? toset(["sms-marketing-v1", "kyc-evidence-v1", "profile-name-review-v1", "app-updates-v1", "ongoing-trip-expiry-v1", "kyc-review-sync-v1", "store-imports-v1", "safety-admin-sms-v1"]) : toset([])
  alarm_name          = "${local.jobs_name}-${each.value}-waiting"
  namespace           = "Zwanga/BackgroundJobs"
  metric_name         = "OldestWaitingSeconds"
  dimensions          = { Service = "background-jobs", Environment = var.environment, Queue = each.value }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 300
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
resource "aws_cloudwatch_metric_alarm" "jobs_failed" {
  for_each            = var.enable_background_jobs_infra && var.background_jobs_desired_count > 0 ? toset(["sms-marketing-v1", "kyc-evidence-v1", "profile-name-review-v1", "app-updates-v1", "ongoing-trip-expiry-v1", "kyc-review-sync-v1", "store-imports-v1", "safety-admin-sms-v1"]) : toset([])
  alarm_name          = "${local.jobs_name}-${each.value}-failed"
  namespace           = "Zwanga/BackgroundJobs"
  metric_name         = "FailedJobs"
  dimensions          = { Service = "background-jobs", Environment = var.environment, Queue = each.value }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
resource "aws_cloudwatch_metric_alarm" "jobs_redis_memory" {
  count               = var.enable_background_jobs_infra ? 2 : 0
  alarm_name          = "${local.jobs_name}-redis-memory-${count.index + 1}"
  namespace           = "AWS/ElastiCache"
  metric_name         = "DatabaseMemoryUsagePercentage"
  dimensions          = { CacheClusterId = "${local.jobs_name}-${format("%03d", count.index + 1)}", CacheNodeId = "0001" }
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 70
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "missing"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}
