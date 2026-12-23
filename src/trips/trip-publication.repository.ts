import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { Trip, TripStatus } from './entities/trip.entity';
import { lockTripBookingCreation } from '../bookings/bookable-trip-transaction';
import { assertTripPublicationWithdrawable } from './trip-lifecycle.policy';

/** Retire a never-started publication, without deleting bookings or money history. */
export function withdrawTripPublication(
  repository: Repository<Trip>,
  id: string,
  driverId: string,
): Promise<void> {
  return repository.manager.transaction('READ COMMITTED', async (manager) => {
    await manager.query("SET LOCAL lock_timeout = '3s'");
    await manager.query("SET LOCAL statement_timeout = '10s'");
    await lockTripBookingCreation(manager, id);
    const trips = manager.getRepository(Trip);
    // FOR UPDATE also waits for a concurrent FK insert into bookings. The next
    // statement gets a fresh snapshot, including that committed reservation.
    const trip = await trips.findOne({
      where: { id, driverId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!trip) throw new NotFoundException('Trajet non trouvé');
    assertTripPublicationWithdrawable(trip);
    const [result] = await manager.query(
      `SELECT EXISTS (
      SELECT 1 FROM bookings b WHERE b."tripId" = $1 AND (
        b.status NOT IN ('cancelled', 'rejected', 'expired')
        OR b."paymentStatus" NOT IN ('not_required', 'failed', 'cancelled')
        OR b."paymentTransactionId" IS NOT NULL OR b."paymentReference" IS NOT NULL
        OR b."paidAt" IS NOT NULL OR b."cashReceivedAt" IS NOT NULL
        OR b."pickedUp" OR b."pickedUpAt" IS NOT NULL
        OR b."pickedUpConfirmedByPassenger" OR b."pickedUpConfirmedAt" IS NOT NULL
        OR b."droppedOff" OR b."droppedOffAt" IS NOT NULL
        OR b."droppedOffConfirmedByPassenger" OR b."droppedOffConfirmedAt" IS NOT NULL
      )
    ) AS blocked`,
      [id],
    );
    if (result?.blocked !== false) {
      throw new BadRequestException({
        code: 'TRIP_WITHDRAWAL_HAS_BOOKINGS',
        message:
          'Ce trajet contient une réservation active ou un règlement à conserver. Utilisez le parcours d’annulation avec notification des passagers.',
      });
    }
    // Narrow write: no stale location, seat count, relation, or financial field.
    await trips.update({ id, driverId }, { status: TripStatus.CANCELLED });
  });
}
