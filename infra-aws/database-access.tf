# Prepare credentials outside Terraform. Only parameter names are inspected.
variable "enable_database_role_isolation" {
  type        = bool
  default     = false
  description = "Switch API, worker and migrations together after provisioning and testing the three database roles."
}

variable "enable_database_restore_task" {
  type        = bool
  default     = false
  description = "Register the destructive restore task only during a reviewed recovery window."
}

locals {
  database_parameter_path = "${local.ssm_prefix}/database"
  database_parameter_arn  = "arn:${data.aws_partition.current.partition}:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter${local.database_parameter_path}"
  migration_task_arn      = replace(local.ecs_task_definition_arn_pattern, ":*", "-migration:*")
  database_role_names     = ["API_URL", "WORKER_URL", "MIGRATION_URL"]
}

data "aws_ssm_parameters_by_path" "database_access" {
  count           = var.enable_database_role_isolation || var.enable_database_restore_task ? 1 : 0
  path            = local.database_parameter_path
  recursive       = false
  with_decryption = false

  lifecycle {
    postcondition {
      condition = alltrue([for name in concat(
        var.enable_database_role_isolation ? local.database_role_names : [],
        var.enable_database_restore_task ? ["RESTORE_URL"] : []
      ) : try(self.types[index(self.names, "${local.database_parameter_path}/${name}")] == "SecureString", false)])
      error_message = "Missing database role parameters. Provision the required SecureString URLs before switching roles."
    }
  }
}

# This role is never passed to the application or the GitHub deployment job.
resource "aws_iam_role" "restore_execution" {
  count              = var.enable_database_restore_task ? 1 : 0
  name               = "${local.name_prefix}-RestoreExecution"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume_role.json
}

resource "aws_iam_role_policy" "restore_execution" {
  count = var.enable_database_restore_task ? 1 : 0
  role  = aws_iam_role.restore_execution[0].id
  name  = "restore-inputs"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ssm:GetParameters"], Resource = [
        local.database_import_source_url_parameter_arn, "${local.database_parameter_arn}/RESTORE_URL"
      ] },
      { Effect = "Allow", Action = ["kms:Decrypt"], Resource = aws_kms_key.application.arn,
      Condition = { StringEquals = { "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com" } } },
      { Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"],
      Resource = "${trimsuffix(aws_cloudwatch_log_group.database_import.arn, ":*")}:*" },
      { Effect = "Allow", Action = ["kms:GenerateDataKey", "kms:Decrypt"], Resource = aws_kms_key.observability.arn,
        Condition = { StringEquals = { "kms:ViaService" = "logs.${var.aws_region}.amazonaws.com" },
      ArnEquals = { "kms:EncryptionContext:aws:logs:arn" = trimsuffix(aws_cloudwatch_log_group.database_import.arn, ":*") } } }
    ]
  })
}
