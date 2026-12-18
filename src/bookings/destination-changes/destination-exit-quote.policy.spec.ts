import type { Booking } from '../entities/booking.entity';
import { capturePassengerInterruptionEvidence } from '../passenger-interruption-evidence';
import { calculateInterruptionFare } from '../interruption-fare';
import { DestinationExitQuote } from './destination-exit-quote.entity';
import { requireDestinationExitQuote } from './destination-exit-quote.policy';

const now = Date.parse('2026-12-17T12:00:00Z');
function fixture() {
  const booking = { id: 'booking', passengerId: 'passenger', tripId: 'trip', paymentAmount: 10000,
    grossPaymentAmount: 10000, waitingFeeAmount: 0, trip: { driverId: 'driver', pricePerSeat: 10000,
      currentLocation: { type: 'Point', coordinates: [15.32, -4.32] }, lastLocationUpdateAt: new Date(now),
      departurePoint: { type: 'Point', coordinates: [15.3, -4.32] }, arrivalPoint: { type: 'Point', coordinates: [15.4, -4.4] } },
  } as Booking;
  const quote: DestinationExitQuote = { bookingId: booking.id, passengerId: booking.passengerId, changeId: 'change',
    fare: { ...calculateInterruptionFare(10000, 10000, 10000, 2000), bookingId: booking.id, prepaidAmount: 0, isEstimate: true },
    evidence: capturePassengerInterruptionEvidence(booking, now), issuedAt: new Date(now), expiresAt: new Date(now + 60000) };
  return { booking, quote };
}

describe('frozen destination recovery exit quote', () => {
  it('accepts the original quote despite later driver movement or stale GPS, without mutating its receipt', () => {
    const { booking, quote } = fixture();
    booking.trip.currentLocation!.coordinates[0] += 0.1;
    booking.trip.lastLocationUpdateAt = null;
    const fare = requireDestinationExitQuote(booking, quote, 'change', 2000, now + 59999);
    fare.prepaidAmount = 2000;
    expect(quote.fare.prepaidAmount).toBe(0);
    expect(fare.passengerAmount).toBe(2000);
  });
  it.each(['missing', 'expired', 'future', 'invalid_time', 'extended', 'booking', 'passenger', 'change', 'fare_booking',
    'price', 'destination', 'driver', 'waiting', 'amount', 'no_amount'])('rejects %s evidence', condition => {
    const { booking, quote } = fixture();
    if (condition === 'expired') quote.expiresAt = new Date(now);
    if (condition === 'future') quote.issuedAt = new Date(now + 1);
    if (condition === 'invalid_time') quote.expiresAt = new Date(NaN);
    if (condition === 'extended') quote.expiresAt = new Date(now + 60001);
    if (condition === 'booking') quote.bookingId = 'other';
    if (condition === 'fare_booking') quote.fare.bookingId = 'other';
    if (condition === 'passenger') quote.passengerId = 'other';
    if (condition === 'change') quote.changeId = 'other';
    if (condition === 'price') booking.paymentAmount = 12000;
    if (condition === 'destination') booking.trip.arrivalPoint!.coordinates[0] += 0.1;
    if (condition === 'driver') booking.trip.driverId = 'other';
    if (condition === 'waiting') booking.waitingFeeAmount = 500;
    expect(() => requireDestinationExitQuote(booking, condition === 'missing' ? null : quote, 'change',
      condition === 'no_amount' ? undefined : condition === 'amount' ? 1500 : 2000, now)).toThrow();
  });
});
