const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const read = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8');

test('ALB production profiles use the non-throttled liveness endpoint', () => {
  assert.match(
    read('infra-aws/production.auto.tfvars'),
    /alb_health_check_path\s*=\s*"\/health\/live"/,
  );
  assert.equal(
    JSON.parse(read('infra-aws/profiles/capacity-175.tfvars.json'))
      .alb_health_check_path,
    '/health/live',
  );
  assert.match(
    read('src/health/health.controller.ts'),
    /@Get\('live'\)[\s\S]*?@SkipThrottle\(\)/,
  );
});
test('trusted proxies derive from ALB subnets and cannot be replaced by an external SSM parameter', () => {
  assert.match(
    read('infra-aws/alb.tf'),
    /subnets\s*=\s*aws_subnet\.public\[\*\]\.id/,
  );
  assert.match(
    read('infra-aws/ecs.tf'),
    /TRUSTED_PROXY_CIDRS\s*=\s*join\(",", aws_subnet\.public\[\*\]\.cidr_block\)/,
  );
  const ssm = read('infra-aws/ssm.tf');
  const ecs = read('infra-aws/ecs.tf');
  assert.match(ecs, /environment = \[[\s\S]*?name = "TRUSTED_PROXY_CIDRS", value = local\.ecs_base_environment\.TRUSTED_PROXY_CIDRS/);
  assert.match(ecs, /name = "STORE_IMPORTS_BULLMQ_ENABLED", value = tostring\(var\.enable_store_imports_bullmq\)/);
  assert.match(ecs, /secrets = \[[\s\S]*?if !contains\(\["TRUSTED_PROXY_CIDRS", "STORE_IMPORTS_BULLMQ_ENABLED"\], name\)/);
  assert.match(ssm, /for_each\s*=\s*local.ecs_base_environment/);
  assert.match(
    ssm,
    /reserved_runtime_environment_variable_names[\s\S]*?"TRUSTED_PROXY_CIDRS"/,
  );
  assert.match(
    ssm,
    /manual_external_runtime_environment_parameter_arns_by_env[\s\S]*?name != "TRUSTED_PROXY_CIDRS"/,
  );
  assert.match(
    read('src/main.ts'),
    /trustedProxyCidrs\([\s\S]*?get<string>\('NODE_ENV'\)/,
  );
});
