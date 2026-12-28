# Provision separately, deploy the immutable worker image, then enable API cutover.
# Defaults create nothing and leave existing capacity/cache/cron behaviour unchanged.
variable "enable_background_jobs_infra" {
  type    = bool
  default = false
}
variable "enable_store_imports_bullmq" {
  description = "Disable only the API Store import cron after verifying the store-imports-v1 worker."
  type        = bool
  default     = false
  validation {
    condition     = !var.enable_store_imports_bullmq || (var.enable_background_jobs_infra && var.background_jobs_desired_count >= 1)
    error_message = "Store import cutover requires provisioned infrastructure and at least one worker."
  }
}
variable "enable_background_jobs" {
  description = "Disable API SMS/KYC/profile/app-update/trip-expiry/store-import legacy crons after the matching jobs image is verified healthy."
  type        = bool
  default     = false
  validation {
    condition     = !var.enable_background_jobs || (var.enable_background_jobs_infra && var.background_jobs_desired_count >= 1)
    error_message = "BullMQ cutover requires provisioned infrastructure and at least one worker."
  }
}
variable "background_jobs_desired_count" {
  description = "Keep zero until CI has pinned a worker-capable image. No autoscaling in this first rollout."
  type        = number
  default     = 0
  validation {
    condition     = contains([0, 1, 2], var.background_jobs_desired_count)
    error_message = "Use 0 (prepare), 1 or 2 workers; each adds at most three SQL connections."
  }
}
variable "background_jobs_proxy_security_group_id" {
  description = "Existing Mobishastra proxy SG, same VPC; adds only worker TCP/3128 rules. Required before SMS cutover."
  type        = string
  default     = null
  validation {
    condition     = !var.enable_background_jobs || var.background_jobs_proxy_security_group_id != null
    error_message = "Supply the existing private Mobishastra proxy SG before enabling BullMQ."
  }
}

locals {
  jobs_name        = "${local.name_prefix}-jobs"
  jobs_service_arn = "arn:${data.aws_partition.current.partition}:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:service/${local.ecs_cluster_name}/${local.jobs_name}"
  jobs_task_arn    = "arn:${data.aws_partition.current.partition}:ecs:${var.aws_region}:${data.aws_caller_identity.current.account_id}:task-definition/${local.jobs_name}:*"
  # Exclude JWT, payments, OTP lifecycle and unrelated third-party credentials.
  jobs_secret_allowlist = toset([
    "DATABASE_URL", "DATABASE_SSL_CA_FILE", "DATABASE_SSL_REJECT_UNAUTHORIZED", "AWS_REGION", "AWS_S3_BUCKET_NAME", "AWS_S3_PUBLIC_BUCKET",
    "DIDIT_API_KEY", "DIDIT_KYC_API_KEY", "DIDIT_KYC_ARCHIVE_ENABLED", "DIDIT_KYC_ARCHIVE_FULL_DATA_ENABLED", "DIDIT_ADMIN_REVIEW_ENABLED",
    "DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED", "SAFETY_ADMIN_SMS_ENABLED", "MOBISHASTRA_SENDER_ID", "MOBISHASTRA_PROXY_REQUIRED",
    "DIDIT_KYC_ARCHIVE_RETENTION_DAYS", "DIDIT_KYC_MEDIA_HOSTS", "MOBISHASTRA_PROFILE_ID", "MOBISHASTRA_PASSWORD",
    "MOBISHASTRA_SMS_URL", "MOBISHASTRA_PROXY_URL", "APP_UPDATES_ENABLED", "GOOGLE_MAPS_API_KEY",
    "APP_UPDATES_FROM_STORES_ENABLED", "STORE_MANAGEMENT_ENABLED", "STORE_SYNC_ENABLED", "STORE_REVIEW_REPLIES_ENABLED",
    "STORE_GOOGLE_AUTH_MODE", "STORE_GOOGLE_PACKAGE_NAME", "STORE_GOOGLE_CLIENT_EMAIL", "STORE_GOOGLE_PRIVATE_KEY",
    "STORE_GOOGLE_WIF_AUDIENCE", "STORE_GOOGLE_REPORTS_BUCKET", "STORE_GOOGLE_TEMPORARY_EDITS_ENABLED",
    "STORE_APPLE_APP_ID", "STORE_APPLE_ISSUER_ID", "STORE_APPLE_KEY_ID", "STORE_APPLE_PRIVATE_KEY",
    "STORE_APPLE_SALES_REPORTS_ENABLED", "STORE_APPLE_VENDOR_NUMBER",
    "STORE_APPLE_REPORT_HOSTS", "STORE_GOOGLE_INSTALL_DIMENSIONS",
  ])
  jobs_secrets = [for name, arn in merge(
    local.ecs_environment_parameter_arns_by_env, local.generated_runtime_environment_parameter_arns_by_env,
    local.external_runtime_environment_parameter_arns_by_env, local.generated_secret_parameter_arns_by_env,
    var.enable_database_role_isolation ? { DATABASE_URL = "${local.database_parameter_arn}/WORKER_URL" } : {},
    ) : { name = name, valueFrom = arn }
  if contains(local.jobs_secret_allowlist, name) || startswith(name, "SMS_MARKETING_") || name == "BULLMQ_REDIS_URL"]
}

resource "aws_elasticache_parameter_group" "jobs" {
  count       = var.enable_background_jobs_infra ? 1 : 0
  name        = "${local.jobs_name}-noeviction"
  family      = "valkey7"
  description = "BullMQ only; never evict jobs to make space for cache"
  parameter {
    name  = "maxmemory-policy"
    value = "noeviction"
  }
}
resource "random_password" "jobs_auth" {
  count   = var.enable_background_jobs_infra ? 1 : 0
  length  = 32
  special = false
}
resource "aws_security_group" "jobs_worker" {
  count       = var.enable_background_jobs_infra ? 1 : 0
  name        = "${local.jobs_name}-worker"
  description = "No inbound traffic; jobs worker egress only"
  vpc_id      = aws_vpc.main.id
}
resource "aws_security_group" "jobs_redis" {
  count       = var.enable_background_jobs_infra ? 1 : 0
  name        = "${local.jobs_name}-redis"
  description = "Dedicated BullMQ Valkey; worker only"
  vpc_id      = aws_vpc.main.id
}
resource "aws_vpc_security_group_ingress_rule" "jobs_redis" {
  count                        = var.enable_background_jobs_infra ? 1 : 0
  security_group_id            = aws_security_group.jobs_redis[0].id
  referenced_security_group_id = aws_security_group.jobs_worker[0].id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}
resource "aws_vpc_security_group_egress_rule" "jobs_redis" {
  count                        = var.enable_background_jobs_infra ? 1 : 0
  security_group_id            = aws_security_group.jobs_worker[0].id
  referenced_security_group_id = aws_security_group.jobs_redis[0].id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}
resource "aws_vpc_security_group_ingress_rule" "jobs_database" {
  count                        = var.enable_background_jobs_infra ? 1 : 0
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.jobs_worker[0].id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_egress_rule" "jobs_database" {
  count                        = var.enable_background_jobs_infra ? 1 : 0
  security_group_id            = aws_security_group.jobs_worker[0].id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_egress_rule" "jobs_https" {
  count             = var.enable_background_jobs_infra ? 1 : 0
  security_group_id = aws_security_group.jobs_worker[0].id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
resource "aws_vpc_security_group_egress_rule" "jobs_dns" {
  for_each          = var.enable_background_jobs_infra ? toset(["tcp", "udp"]) : toset([])
  security_group_id = aws_security_group.jobs_worker[0].id
  cidr_ipv4         = "${cidrhost(var.vpc_cidr, 2)}/32"
  ip_protocol       = each.value
  from_port         = 53
  to_port           = 53
}
resource "aws_vpc_security_group_ingress_rule" "jobs_proxy" {
  count                        = var.enable_background_jobs_infra && var.background_jobs_proxy_security_group_id != null ? 1 : 0
  security_group_id            = var.background_jobs_proxy_security_group_id
  referenced_security_group_id = aws_security_group.jobs_worker[0].id
  ip_protocol                  = "tcp"
  from_port                    = 3128
  to_port                      = 3128
}
resource "aws_vpc_security_group_egress_rule" "jobs_proxy" {
  count                        = var.enable_background_jobs_infra && var.background_jobs_proxy_security_group_id != null ? 1 : 0
  security_group_id            = aws_security_group.jobs_worker[0].id
  referenced_security_group_id = var.background_jobs_proxy_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 3128
  to_port                      = 3128
}
resource "aws_elasticache_replication_group" "jobs" {
  count                      = var.enable_background_jobs_infra ? 1 : 0
  replication_group_id       = local.jobs_name
  description                = "BullMQ wakeups; durable business outbox remains PostgreSQL"
  engine                     = "valkey"
  engine_version             = "7.2"
  auto_minor_version_upgrade = true
  node_type                  = "cache.t4g.micro"
  num_cache_clusters         = 2
  automatic_failover_enabled = true
  multi_az_enabled           = true
  parameter_group_name       = aws_elasticache_parameter_group.jobs[0].name
  subnet_group_name          = aws_elasticache_subnet_group.main.name
  security_group_ids         = [aws_security_group.jobs_redis[0].id]
  port                       = 6379
  at_rest_encryption_enabled = true
  kms_key_id                 = aws_kms_key.application.arn
  transit_encryption_enabled = true
  transit_encryption_mode    = "required"
  auth_token                 = random_password.jobs_auth[0].result
  auth_token_update_strategy = "ROTATE"
  snapshot_retention_limit   = 7
  snapshot_window            = "02:00-03:00"
  maintenance_window         = "sun:04:30-sun:05:30"
  apply_immediately          = false
}
resource "aws_ssm_parameter" "jobs_redis_url" {
  count  = var.enable_background_jobs_infra ? 1 : 0
  name   = "${local.ssm_prefix}/BULLMQ_REDIS_URL"
  type   = "SecureString"
  key_id = aws_kms_key.application.arn
  value  = "rediss://:${random_password.jobs_auth[0].result}@${aws_elasticache_replication_group.jobs[0].primary_endpoint_address}:6379/0"
}
resource "aws_cloudwatch_log_group" "jobs" {
  count             = var.enable_background_jobs_infra ? 1 : 0
  name              = "/ecs/${local.name_prefix}/jobs"
  retention_in_days = var.cloudwatch_log_retention_days
  kms_key_id        = aws_kms_key.observability.arn
}
resource "aws_iam_role" "jobs" {
  count              = var.enable_background_jobs_infra ? 1 : 0
  name               = "${local.name_prefix}-JobsRole"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume_role.json
}
resource "aws_iam_role_policy" "jobs_evidence" {
  count = var.enable_background_jobs_infra && var.application_s3_bucket_name != null ? 1 : 0
  role  = aws_iam_role.jobs[0].id
  name  = "private-kyc-evidence"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion"],
    Resource = "arn:${data.aws_partition.current.partition}:s3:::${var.application_s3_bucket_name}/kyc/evidence/*" },
    { Effect   = "Allow", Action = ["s3:ListBucketVersions"],
      Resource = "arn:${data.aws_partition.current.partition}:s3:::${var.application_s3_bucket_name}",
    Condition = { StringLike = { "s3:prefix" = "kyc/evidence/*" } } },
  ] })
}
resource "aws_ecs_task_definition" "jobs" {
  count                    = var.enable_background_jobs_infra ? 1 : 0
  family                   = local.jobs_name
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "256"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.ecs_task_execution.arn
  task_role_arn            = aws_iam_role.jobs[0].arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.ecs_task_cpu_architecture
  }
  container_definitions = jsonencode([{
    name    = "jobs", image = "${aws_ecr_repository.backend.repository_url}:${var.ecs_image_tag}", essential = true,
    command = ["node", "dist/background-jobs/main.js"], stopTimeout = 120,
    environment = [
      { name = "NODE_ENV", value = "production" },
      { name = "BULLMQ_ENABLED", value = "true" },
      { name = "BULLMQ_PREFIX", value = local.name_prefix },
      { name = "BULLMQ_METRICS_ENVIRONMENT", value = var.environment },
      { name = "REDIS_HOST", value = aws_elasticache_replication_group.redis.primary_endpoint_address },
      { name = "NODE_OPTIONS", value = "--max-old-space-size=640" },
      { name = "TYPEORM_SYNCHRONIZE", value = "false" },
    ],
    secrets = local.jobs_secrets,
    logConfiguration = { logDriver = "awslogs", options = {
      awslogs-group = aws_cloudwatch_log_group.jobs[0].name, awslogs-region = var.aws_region, awslogs-stream-prefix = "jobs",
    } },
    healthCheck = { command = ["CMD-SHELL", "wget -q -O - http://127.0.0.1:5201/health/live >/dev/null || exit 1"],
    interval = 30, timeout = 5, retries = 3, startPeriod = 60 },
  }])
  depends_on = [aws_iam_role_policy.ecs_task_execution_secrets, aws_iam_role_policy.jobs_evidence]
}
resource "aws_ecs_service" "jobs" {
  count                              = var.enable_background_jobs_infra ? 1 : 0
  name                               = local.jobs_name
  cluster                            = aws_ecs_cluster.main.id
  task_definition                    = aws_ecs_task_definition.jobs[0].arn
  desired_count                      = var.background_jobs_desired_count
  launch_type                        = "FARGATE"
  platform_version                   = "LATEST"
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  network_configuration {
    subnets          = aws_subnet.public[*].id
    security_groups  = [aws_security_group.jobs_worker[0].id]
    assign_public_ip = true
  }
  lifecycle { ignore_changes = [task_definition] }
}
output "background_jobs_service_name" {
  value = var.enable_background_jobs_infra ? local.jobs_name : null
}
