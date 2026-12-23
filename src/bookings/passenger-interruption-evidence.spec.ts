import type { Booking } from './entities/booking.entity';
import {
  capturePassengerInterruptionEvidence,
  assertPassengerInterruptionEvidence,
} from './passenger-interruption-evidence';

const now = Date.parse('2026-12-15T12:00:00Z');
function fixture() {
  return {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    paymentAmount: 10000,
    grossPaymentAmount: 10000,
    waitingFeeAmount: 0,
    numberOfSeats: 1,
    trip: {
      driverId: 'driver',
      pricePerSeat: 10000,
      currentLocation: { type: 'Point', coordinates: [15.32, -4.32] },
      departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      arrivalPoint: { type: 'Point', coordinates: [15.4, -4.4] },
      lastLocationUpdateAt: new Date(now - 1000),
    },
  } as Booking;
}

describe('server-side early exit fare evidence', () => {
  it('accepts a fresh stable quote, including a later timestamp and GPS jitter', () => {
    const booking = fixture();
    const evidence = capturePassengerInterruptionEvidence(booking, now);
    booking.trip.lastLocationUpdateAt = new Date(now);
    booking.trip.currentLocation!.coordinates[0] += 0.0001;
    expect(evidence.location.coordinates).toEqual([15.32, -4.32]);
    expect(() =>
      assertPassengerInterruptionEvidence(booking, evidence, now),
    ).not.toThrow();
  });

  it.each([
    'stale_quote',
    'future_quote',
    'older_sample',
    'movement',
    'destination',
    'origin',
    'price',
    'waiting',
    'driver',
  ])('rejects changed %s before any write', (change) => {
    const booking = fixture();
    const evidence = capturePassengerInterruptionEvidence(booking, now);
    if (change === 'stale_quote') evidence.recordedAt = now - 90001;
    if (change === 'future_quote') evidence.recordedAt = now + 5001;
    if (change === 'older_sample')
      booking.trip.lastLocationUpdateAt = new Date(now - 2000);
    if (change === 'movement')
      booking.trip.currentLocation!.coordinates[0] += 0.01;
    if (change === 'destination')
      booking.trip.arrivalPoint!.coordinates[0] += 0.01;
    if (change === 'origin')
      booking.trip.departurePoint!.coordinates[0] += 0.01;
    if (change === 'price') booking.paymentAmount = 9500;
    if (change === 'waiting') booking.waitingFeeAmount = 500;
    if (change === 'driver') booking.trip.driverId = 'replacement';
    expect(() =>
      assertPassengerInterruptionEvidence(booking, evidence, now),
    ).toThrow('Actualisez');
  });

  it.each([null, new Date(NaN), new Date(now + 5001), new Date(now - 90001)])(
    'rejects an invalid or outdated driver timestamp: %s',
    (timestamp) => {
      const booking = fixture();
      booking.trip.lastLocationUpdateAt = timestamp;
      expect(() => capturePassengerInterruptionEvidence(booking, now)).toThrow(
        'Position du conducteur',
      );
    },
  );

  it.each([0, 1, 4999, 5000])('accepts bounded device clock skew of %i ms', (skew) => {
    const booking = fixture();
    booking.trip.lastLocationUpdateAt = new Date(now + skew);
    const evidence = capturePassengerInterruptionEvidence(booking, now);
    expect(() => assertPassengerInterruptionEvidence(booking, evidence, now)).not.toThrow();
  });

  it('accepts the freshness boundary', () => {
    const booking = fixture();
    booking.trip.lastLocationUpdateAt = new Date(now - 90000);
    expect(() =>
      capturePassengerInterruptionEvidence(booking, now),
    ).not.toThrow();
  });
});
