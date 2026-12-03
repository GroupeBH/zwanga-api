'use strict';
// Preloaded only by the isolated smoke test, never shipped as a runtime option.
const { restrictConnections } = require('../load/isolation.cjs');
const { isolateWorkerHealth } = require('./worker-health.cjs');
isolateWorkerHealth((port) =>
  process.send?.({ type: 'isolated-health-ready', port }),
);
restrictConnections([
  Number(process.env.DATABASE_PORT),
  Number(new URL(process.env.BULLMQ_REDIS_URL).port),
]);
process.on('message', (message) => {
  if (message === 'test-sigterm') {
    process.disconnect();
    process.emit('SIGTERM'); // Windows kill() is not a POSIX signal: exercise the actual registered handler.
  }
});
