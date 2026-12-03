const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { inspect, inventory } = require('../../scripts/architecture/background-work-inventory.cjs');

test('inventory follows imported decorator aliases, not comments or unrelated decorators', () => {
  const entries = inspect('fixture.ts', `
    import { Cron as Scheduled, Interval } from '@nestjs/schedule';
    import { Post } from '@nestjs/common';
    import { Cron } from 'unrelated';
    class Example {
      // @Cron('* * * * *') is not a job.
      @Scheduled('0 4 * * *', { timeZone: 'Africa/Kinshasa' }) daily() {}
      @Interval(60000) sweep() {}
      @Cron('unrelated') excluded() {}
      @Post('flexpay/callback') incoming() {}
      @Post('bookings') create() {}
    }
  `);
  assert.deepEqual(entries.map(e => [e.handler, e.kind]), [
    ['Example.daily', 'Cron'], ['Example.sweep', 'Interval'], ['Example.incoming', 'webhook-candidate'],
  ]);
  assert.ok(entries[0].arguments[1].includes('Africa/Kinshasa'));
});
test('real inventory includes deferred work and synchronous webhook boundaries, excluding specs', () => {
  const entries = inventory(resolve(__dirname, '../..'));
  assert.ok(entries.some(e => e.handler === 'AppUpdateScheduler.scheduledTick'));
  assert.ok(entries.some(e => e.handler === 'BookingPaymentWebhookController.handleFlexPayCallback'));
  assert.ok(entries.some(e => e.file === 'src/tracking/ride-progress.worker.ts'));
  assert.ok(entries.every(e => !e.file.endsWith('.spec.ts')));
  assert.equal(entries.filter(e => e.file === 'src/app-updates/app-update-dispatch.service.ts').length, 0);
});
