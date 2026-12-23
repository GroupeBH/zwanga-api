import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Trip, TripStatus } from './entities/trip.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { lockTripBookingCreation } from '../bookings/bookable-trip-transaction';
import { hasUnfinishedTripPickup } from './trip-lifecycle.policy';

/** Lifecycle command, not a generic edit. No push/network I/O under SQL locks. */
export function pauseTripBeforePickup(
  repository: Repository<Trip>,
  id: string,
  driverId: string,
): Promise<{ trip: Trip; acceptedBookings: Booking[] }> {
  return repository.manager.transaction('READ COMMITTED', async (manager) => {
    await manager.query("SET LOCAL lock_timeout = '3s'");
    await manager.query("SET LOCAL statement_timeout = '10s'");
    await lockTripBookingCreation(manager, id);
    const trips = manager.getRepository(Trip);
    const trip = await trips.findOne({
      where: { id, driverId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!trip) throw new NotFoundException('Trajet non trouvé');
    if (trip.status !== TripStatus.ACTIVE) {
      throw new BadRequestException(
        'Seul un trajet en cours peut être mis en pause.',
      );
    }
    const bookings = await manager
      .getRepository(Booking)
      .createQueryBuilder('b')
      .select([
        'b.id',
        'b.passengerId',
        'b.status',
        'b.pickedUp',
        'b.pickedUpAt',
        'b.pickedUpConfirmedByPassenger',
        'b.pickedUpConfirmedAt',
        'b.droppedOff',
        'b.droppedOffAt',
        'b.droppedOffConfirmedByPassenger',
        'b.droppedOffConfirmedAt',
      ])
      .where('b."tripId" = :id', { id })
      .andWhere(
        `(b.status IN ('accepted', 'boarding_uncertain') OR b."pickedUp"
        OR b."pickedUpAt" IS NOT NULL OR b."pickedUpConfirmedByPassenger"
        OR b."pickedUpConfirmedAt" IS NOT NULL)`,
      )
      .orderBy('b.id', 'ASC')
      .setLock('pessimistic_write')
      .getMany();
    if (bookings.some(hasUnfinishedTripPickup)) {
      throw new BadRequestException(
        'Vous ne pouvez pas interrompre un trajet avec des passagers déjà récupérés ou un embarquement incertain.',
      );
    }
    await trips.update({ id, driverId }, { status: TripStatus.PENDING, ongoingExpiryAnchorAt: new Date() });
    trip.status = TripStatus.PENDING;
    return {
      trip,
      acceptedBookings: bookings.filter(
        (b) => b.status === BookingStatus.ACCEPTED,
      ),
    };
  });
}
