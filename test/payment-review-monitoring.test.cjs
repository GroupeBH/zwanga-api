const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const read = file => readFileSync(resolve(__dirname, '..', file), 'utf8');
const infra = read('infra-aws/payment-reconciliation-monitoring.tf');

test('payment review alarm observes the API marker, not the BullMQ log group', () => {
  assert.match(infra, /log_group_name\s*=\s*aws_cloudwatch_log_group\.ecs_app\.name/);
  assert.match(infra, /pattern\s*=\s*"\\"PAYMENT_REVIEW_REQUIRED\\""/);
  const service = read('src/payments/payment-reconciliation.service.ts');
  assert.match(service, /PAYMENT_REVIEW_REQUIRED/);
  assert.match(service, /acknowledged\.some\(\(row\) => row\.reviewRequiredAt\) &&\s*reviewReason/);
});

test('review metric is environment-scoped without identity or raw data dimensions', () => {
  assert.match(infra, /namespace\s*=\s*"\$\{var.project_name\}\/\$\{var.environment\}\/Payments"/);
  assert.match(infra, /value\s*=\s*"1"/);
  assert.match(infra, /default_value\s*=\s*0/);
  assert.doesNotMatch(infra, /dimensions\s*=/);
});

test('review transitions notify existing operators without payment actions or false resolution email', () => {
  assert.match(infra, /threshold\s*=\s*1/);
  assert.match(infra, /statistic\s*=\s*"Sum"/);
  assert.match(infra, /period\s*=\s*60/);
  assert.match(infra, /treat_missing_data\s*=\s*"notBreaching"/);
  assert.match(infra, /alarm_actions\s*=\s*\[aws_sns_topic.alerts.arn\]/);
  assert.doesNotMatch(infra, /ok_actions\s*=/);
  assert.match(infra, /NOT a resolved backlog/);
});
