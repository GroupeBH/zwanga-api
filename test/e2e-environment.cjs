'use strict';

const { randomBytes } = require('node:crypto');
const { minimalEnvironment } = require('./load/isolation.cjs');

// Nest reads configuration while importing AppModule. Never inherit a developer's
// credentials, provider switches or database URLs, even when invoked outside npm.
process.env = minimalEnvironment({
  NODE_ENV: 'test',
  TZ: 'UTC',
  AWS_EC2_METADATA_DISABLED: 'true',
  JWT_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  GOOGLE_CLIENT_ID: 'http-test.invalid',
  GOOGLE_CLIENT_SECRET: randomBytes(32).toString('hex'),
  GOOGLE_CALLBACK_URL: 'http://127.0.0.1/api/v1/auth/google/callback',
});
