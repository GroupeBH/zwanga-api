'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { isolateWorkerHealth } = require('./worker-health.cjs');

test('isolated worker binds an OS-assigned port and restores the original listener', async () => {
  const original = http.Server.prototype.listen;
  let reported;
  const restore = isolateWorkerHealth((port) => {
    reported = port;
  });
  const server = http.createServer((_req, res) => res.end('isolated'));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(5201, '127.0.0.1', resolve);
    });
    assert.equal(reported, server.address().port);
    assert.ok(reported > 0);
    assert.equal(server.address().address, '127.0.0.1');
    const response = await fetch(`http://127.0.0.1:${reported}`);
    assert.equal(await response.text(), 'isolated');
  } finally {
    restore();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(http.Server.prototype.listen, original);
});

test('does not conceal a changed worker port or a public bind address', () => {
  const restore = isolateWorkerHealth(() => assert.fail('Must not listen'));
  try {
    for (const [port, host] of [
      [5200, '127.0.0.1'],
      [5201, '0.0.0.0'],
    ]) {
      const server = http.createServer();
      assert.throws(() => server.listen(port, host), /Unexpected standalone/);
      assert.equal(server.listening, false);
    }
  } finally {
    restore();
  }
});
