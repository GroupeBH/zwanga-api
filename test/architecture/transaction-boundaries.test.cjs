const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  checkTransactionDependencies,
} = require('../../scripts/architecture/transaction-boundaries.cjs');

const allowed = ['typeorm', '../notifications/transactional-notification'];
const check = (source) =>
  checkTransactionDependencies('transaction.ts', source, allowed);

test('transaction gate permits explicit SQL outbox imports, including aliases and type imports', () => {
  assert.deepEqual(
    check(`
    import type { EntityManager } from 'typeorm';
    import { enqueueTransactionalNotifications as enqueue }
      from '../notifications/transactional-notification';
    export async function persist(manager: EntityManager, notifications: []) {
      await enqueue(manager, notifications);
    }
    // import { NotificationsService } from '../notifications/notifications.service';
  `),
    [],
  );
});

for (const dependency of [
  '../notifications/notifications.service',
  '../notifications/transactional-notification-transport',
  '../bookings.service',
  '../common/cache.service',
  '../payments/payments.service',
  '../wallet/wallet.service',
  'bullmq',
  'ioredis',
  '@nestjs/axios',
  'node:https',
]) {
  test(`transaction gate rejects ${dependency}, even with an innocuous alias`, () => {
    assert.match(
      check(`import { send as persist } from '${dependency}';`).join('\n'),
      /unapproved dependency/,
    );
  });
}

test('transaction gate rejects side effects, re-exports and dynamic dependency escapes', () => {
  for (const source of [
    "import '../notifications/notifications.service';",
    "export { send } from '../notifications/transactional-notification';",
    "const notifications = require('../notifications/notifications.service');",
    "async function enqueue() { await import('../notifications/notifications.service'); }",
    'async function enqueue(path: string) { await import(path); }',
    "import transport = require('../notifications/notifications.service');",
    "type Transport = import('../notifications/notifications.service').NotificationsService;",
  ])
    assert.ok(check(source).length, source);
});

test('transaction gate rejects direct network calls in explicitly allowed helpers too', () => {
  for (const source of [
    "fetch('/push')",
    "globalThis.fetch('/push')",
    "globalThis['fetch']('/push')",
    "new WebSocket('wss://example.test')",
    'new XMLHttpRequest()',
    "new EventSource('/events')",
  ])
    assert.match(check(source).join('\n'), /network call/);
});

test('transaction gate fails closed on invalid syntax', () => {
  assert.match(
    check("import { broken from 'typeorm'").join('\n'),
    /cannot parse boundary/,
  );
});
