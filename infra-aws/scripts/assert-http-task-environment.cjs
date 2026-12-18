const { isIP } = require('node:net');

// Validate the task that will actually receive the new image, before ECS
// registration, migrations or update-service. Never print environment values.
function assertHttpTaskEnvironment(container) {
  const entries = (container.environment ?? []).filter(e => e.name === 'TRUSTED_PROXY_CIDRS');
  const secret = (container.secrets ?? []).some(e => e.name === 'TRUSTED_PROXY_CIDRS');
  const value = entries.length === 1 && !secret && typeof entries[0].value === 'string'
    ? entries[0].value : '';
  const cidrs = value.split(',').map(item => item.trim()).filter(Boolean);
  const valid = cidrs.length > 0 && cidrs.every(entry => {
    const [ip, prefix, extra] = entry.split('/');
    const family = isIP(ip);
    return family && extra === undefined && (prefix === undefined ||
      (/^\d+$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (family === 4 ? 32 : 128)));
  });
  if (!valid) throw new Error(
    'HTTP deployment blocked: TRUSTED_PROXY_CIDRS must be explicitly injected by Terraform with the reviewed ALB subnet CIDRs before deploying this image.',
  );
}

module.exports = { assertHttpTaskEnvironment };
