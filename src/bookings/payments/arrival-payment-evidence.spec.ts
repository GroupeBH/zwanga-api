import { Booking, BookingStatus } from '../entities/booking.entity';
import { hasArrivalPaymentEvidence } from './arrival-payment-evidence';

const now = Date.parse('2026-12-17T10:00:00Z');
const point = { type: 'Point' as const, coordinates: [15.3, -4.3] };
function booking(): Booking {
  return {
    passengerId: 'passenger', status: BookingStatus.COMPLETED,
    droppedOff: true, pickedUp: true,
    dropoffDetectionMethod: 'manual_driver_confirmation',
    trip: { currentLocation: point, arrivalPoint: point, lastLocationUpdateAt: new Date(now) },
  } as Booking;
}

describe('independent authority for an arrival wallet debit', () => {
  it('rejects driver-only completion, even with arrival GPS or legacy passenger flags', () => {
    const b = booking();
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
    b.droppedOffConfirmedByPassenger = true;
    b.dropoffDetectionMethod = 'automatic_driver_destination';
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
  });
  it('allows only the reservation holder to explicitly pay', () => {
    expect(hasArrivalPaymentEvidence(booking(), {}, 'driver', now)).toBe(false);
    expect(hasArrivalPaymentEvidence(booking(), {}, 'passenger', now)).toBe(true);
  });
  it('allows a recorded passenger declaration, not a driver declaration', () => {
    const confirm = { decision: 'confirm' as const, eventId: 'event', occurredAt: new Date(now).toISOString(), receivedAt: new Date(now).toISOString() };
    expect(hasArrivalPaymentEvidence(booking(), { dropoff: { driver: confirm } }, undefined, now)).toBe(false);
    expect(hasArrivalPaymentEvidence(booking(), { dropoff: { passenger: confirm } }, undefined, now)).toBe(true);
    expect(hasArrivalPaymentEvidence(booking(), { dropoff: { passenger: { ...confirm, decision: 'reject' } } }, 'passenger', now)).toBe(false);
  });
  it('requires fresh concordant GPS from both parties at the passenger destination', () => {
    const b = booking();
    b.passengerCurrentLocation = point;
    b.passengerLastLocationUpdateAt = new Date(now);
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(true);
    b.passengerLastLocationUpdateAt = new Date(now - 30_001);
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
    b.passengerLastLocationUpdateAt = new Date(now + 5001);
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
    b.passengerLastLocationUpdateAt = new Date(now);
    b.passengerDestinationPoint = { type: 'Point', coordinates: [15.4, -4.4] };
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
  });
  it('preserves the passenger-approved early dropoff and interruption', () => {
    const b = booking();
    b.arrivalPrompt = { acceptedAt: new Date(now).toISOString() } as Booking['arrivalPrompt'];
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(true);
    b.arrivalPrompt = null;
    b.interruptionFareLocked = true;
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(false);
    b.droppedOffConfirmedByPassenger = true;
    expect(hasArrivalPaymentEvidence(b, {}, undefined, now)).toBe(true);
  });
});
