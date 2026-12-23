const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { checkTransactionDependencies } = require('../../scripts/architecture/transaction-boundaries.cjs');

const boundaries = {
  'src/trips/cancel-published-trip.repository.ts': [
    '@nestjs/common', 'typeorm', '../bookings/entities/booking.entity',
    '../bookings/bookable-trip-transaction', '../bookings/cancel-booking',
    '../bookings/booking-fare.policy', '../bookings/payments/trip-cancellation-payments',
    '../notifications/transactional-notification', './entities/trip.entity',
    './trip-cancellation-notifications', './trip-lifecycle.policy',
  ],
  'src/bookings/payments/trip-cancellation-payments.ts': [
    '@nestjs/common', 'typeorm', '../entities/booking.entity',
    '../../payments/enums/trip-payment-mode.enum', '../../users/entities/user.entity',
    '../../wallet/entities/wallet-account.entity',
  ],
  'src/trips/trip-cancellation-notifications.ts': [
    '../bookings/entities/booking.entity', '../notifications/transactional-notification',
    './entities/trip.entity',
  ],
};
for (const [file, allowed] of Object.entries(boundaries)) {
  test(`${file}: cancellation keeps provider, cache and push transports outside SQL`, () => {
    assert.deepEqual(checkTransactionDependencies(file, readFileSync(file, 'utf8'), allowed), []);
  });
}
