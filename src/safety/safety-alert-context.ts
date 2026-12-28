import { EntityManager, In } from 'typeorm';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';

const unlinked = { tripId: null, bookingId: null };
const eligible = [BookingStatus.ACCEPTED, BookingStatus.BOARDING_UNCERTAIN];

/** A stale or foreign reference must never suppress an emergency or identify a third party.
 * Resolve both IDs under shared locks in the same transaction as the alert. */
export async function safetyAlertContext(
  manager: EntityManager,
  userId: string,
  input: { tripId?: string | null; bookingId?: string | null },
) {
  let tripId = input.tripId?.toLowerCase();
  const bookingId = input.bookingId?.toLowerCase();
  if (!tripId && bookingId) {
    const source = await manager.findOne(Booking, {
      select: { tripId: true }, where: { id: bookingId },
    });
    tripId = source?.tripId;
  }
  if (!tripId) return unlinked;
  const trip = await manager.findOne(Trip, {
    select: { id: true, driverId: true },
    where: { id: tripId, status: In([TripStatus.PENDING, TripStatus.ACTIVE]) },
    lock: { mode: 'pessimistic_read' },
  });
  if (!trip) return unlinked;
  if (!bookingId && trip.driverId === userId) return { tripId: trip.id, bookingId: null };

  const booking = await manager.findOne(Booking, {
    select: { id: true },
    where: {
      tripId: trip.id,
      status: In(eligible),
      ...(bookingId ? { id: bookingId } : {}),
      ...(trip.driverId === userId ? {} : { passengerId: userId }),
    },
    lock: { mode: 'pessimistic_read' },
  });
  return booking ? { tripId: trip.id, bookingId: bookingId ?? null } : unlinked;
}
