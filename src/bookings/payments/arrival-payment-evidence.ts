import type { Booking } from '../entities/booking.entity';
import { BookingStatus } from '../entities/booking.entity';
import { isNearDestination } from '../near-arrival-payment';
import {
  hasRideDispute,
  type RideDeclarations,
} from '../../ride-declarations/ride-declaration.model';

/** GPS is reported by clients, not independently attested by the server.
 * A driver's position or declaration alone must never authorize a wallet debit.
 * Call with the booking locked and declarations freshly read from SQL.
 */
export function hasArrivalPaymentEvidence(
  booking: Booking,
  declarations: RideDeclarations,
  payingPassengerId?: string,
  now = Date.now(),
): boolean {
  if (hasRideDispute(declarations)) return false;
  if (payingPassengerId === booking.passengerId && Boolean(payingPassengerId)) {
    return true; // The existing lifecycle/proximity gate still applies.
  }
  if (booking.status !== BookingStatus.COMPLETED) return false;
  if (declarations.dropoff?.passenger?.decision === 'confirm') return true;
  if (booking.arrivalPrompt?.acceptedAt) return true;
  // Both interruption workflows persist this marker only after passenger consent
  // to the server-priced quote; generic driver completion cannot set it.
  if (booking.interruptionFareLocked && booking.droppedOffConfirmedByPassenger) {
    return true;
  }
  const destination = booking.passengerDestinationPoint ?? booking.trip?.arrivalPoint;
  return Boolean(destination &&
    isNearDestination(booking.passengerCurrentLocation,
      booking.passengerLastLocationUpdateAt, destination, now, 40) &&
    isNearDestination(booking.trip?.currentLocation,
      booking.trip?.lastLocationUpdateAt, destination, now, 100));
}
