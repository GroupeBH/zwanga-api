'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { IsolatedBrowser } = require('./browser.cjs');
const vm = require('node:vm');

test('UI polling waits for the navigation body before reading text', async () => {
  const browser = new IsolatedBrowser();
  let attempts = 0;
  browser.evaluate = async (expression) =>
    vm.runInNewContext(expression, {
      document: { body: ++attempts === 1 ? null : { innerText: 'Ready' } },
    });
  await browser.until("document.body.innerText.includes('Ready')", 2000);
  assert.equal(attempts, 2);
});

test('UI polling still propagates genuine script errors', async () => {
  const browser = new IsolatedBrowser();
  browser.evaluate = async (expression) =>
    vm.runInNewContext(expression, { document: { body: {} } });
  await assert.rejects(
    browser.until('missingApplicationFunction()', 2000),
    /missingApplicationFunction/,
  );
});

for (const exits of [true, false]) {
  test(`browser shutdown cleans its timer and listener when ${exits ? 'the process exits' : 'the timeout expires'}`, async (t) => {
    const browser = new IsolatedBrowser();
    const process = new EventEmitter();
    process.exitCode = null;
    process.kill = t.mock.fn();
    browser.process = process;
    let timeout;
    const handle = {};
    t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
      assert.equal(delay, 3000);
      timeout = fn;
      return handle;
    });
    const clear = t.mock.method(globalThis, 'clearTimeout', () => {});
    const stopping = browser.stop();
    assert.equal(process.listenerCount('exit'), 1);
    if (exits) {
      process.exitCode = 0;
      process.emit('exit', 0);
    } else timeout();
    await stopping;
    assert.equal(process.listenerCount('exit'), 0);
    assert.equal(clear.mock.callCount(), 1);
    assert.equal(clear.mock.calls[0].arguments[0], handle);
    assert.equal(process.kill.mock.callCount(), exits ? 0 : 1);
  });
}
