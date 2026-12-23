import type { EntityManager } from 'typeorm';
import { Trip } from '../trips/entities/trip.entity';
import { Booking, BookingStatus } from './entities/booking.entity';

/**
 * Call only after the accepted -> completed write wins, in the same transaction
 * with the trip locked first. The booking is the unit of boarding and dropoff.
 * Pending requests don't consume capacity. Payment can settle independently.
 */
export async function releaseDropoffSeats(
  manager: EntityManager,
  trip: Pick<Trip, 'id' | 'totalSeats' | 'availableSeats'>,
  releasedSeats: number,
): Promise<void> {
  const availableSeats = trip.totalSeats == null
    // Older trips without a published capacity only have the running counter.
    ? trip.availableSeats + releasedSeats
    : Math.max(0, trip.totalSeats - ((await manager.sum(Booking, 'numberOfSeats', {
        tripId: trip.id,
        status: BookingStatus.ACCEPTED,
      })) ?? 0));
  if (availableSeats === trip.availableSeats) return;
  await manager.update(Trip, trip.id, { availableSeats });
  trip.availableSeats = availableSeats;
}
