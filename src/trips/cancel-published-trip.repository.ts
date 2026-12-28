import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { lockTripBookingCreation } from '../bookings/bookable-trip-transaction';
import { assertBookingCancellationState } from '../bookings/cancel-booking';
import { releaseFirstTripSubsidyReservation } from '../bookings/booking-fare.policy';
import {
  refundTripCancellationTokens,
  type RefundBookingTokens,
} from '../bookings/payments/trip-cancellation-payments';
import { enqueueTransactionalNotifications } from '../notifications/transactional-notification';
import { Trip, TripStatus } from './entities/trip.entity';
import { tripCancellationNotifications } from './trip-cancellation-notifications';
import { assertTripDetailsEditable } from './trip-lifecycle.policy';

// Exceptional legacy volumes require review, never partial cancellation.
export const MAX_TRIP_CANCELLATION_BOOKINGS = 100;

export function cancelPublishedTrip(
  repository: Repository<Trip>,
  id: string,
  driverId: string,
  refundTokens: RefundBookingTokens,
  expectedPauseUpdatedAt?: string,
) {
  return repository.manager.transaction('READ COMMITTED', async (manager) => {
    await manager.query("SET LOCAL lock_timeout = '3s'");
    await manager.query("SET LOCAL statement_timeout = '10s'");
    await lockTripBookingCreation(manager, id);
    const trip = await manager.findOne(Trip, {
      where: { id, driverId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!trip) throw new NotFoundException('Trajet non trouvé');
    if (trip.tripRequestId)
      throw new BadRequestException(
        'Utilisez le parcours d’arrêt de la demande de trajet.',
      );
    const previousStatus = trip.status;
    // A concurrent duplicate cannot refund or enqueue notifications twice.
    if (trip.status === TripStatus.CANCELLED)
      return { trip, previousStatus, bookings: [] as Booking[] };
    // Recheck under the trip lock: a second device may have resumed or paused again.
    if (expectedPauseUpdatedAt !== undefined &&
        (trip.status !== TripStatus.PENDING || !trip.startedAt || trip.expiredAt || trip.completedAt ||
          trip.updatedAt.getTime() !== Date.parse(expectedPauseUpdatedAt))) {
      throw new ConflictException({
        code: 'PAUSE_CHANGED',
        message: 'Le trajet a chang\u00e9. Consultez son nouvel \u00e9tat.',
      });
    }
    assertTripDetailsEditable(trip);
    const bookings = await manager
      .getRepository(Booking)
      .createQueryBuilder('b')
      .addSelect('b.rideDeclarations')
      .where('b."tripId" = :id', { id })
      .andWhere(
        `(b.status IN (:...open) OR (b.status <> :completed AND
        (b."pickedUp" OR b."pickedUpAt" IS NOT NULL OR b."pickedUpConfirmedByPassenger"
          OR b."pickedUpConfirmedAt" IS NOT NULL OR b."rideDeclarations"->'pickup'->>'driver' IS NOT NULL
          OR b."rideDeclarations"->'pickup'->>'passenger' IS NOT NULL)
        AND NOT (b."droppedOff" OR b."droppedOffAt" IS NOT NULL
          OR b."droppedOffConfirmedByPassenger" OR b."droppedOffConfirmedAt" IS NOT NULL)))`,
        {
          open: [
            BookingStatus.PENDING,
            BookingStatus.ACCEPTED,
            BookingStatus.BOARDING_UNCERTAIN,
          ],
          completed: BookingStatus.COMPLETED,
        },
      )
      .orderBy('b.id', 'ASC')
      .take(MAX_TRIP_CANCELLATION_BOOKINGS + 1)
      .setLock('pessimistic_write')
      .getMany();
    if (bookings.length > MAX_TRIP_CANCELLATION_BOOKINGS)
      throw new ConflictException({
        code: 'TRIP_CANCELLATION_TOO_MANY_BOOKINGS',
        message:
          'Ce trajet nécessite une vérification par le support avant annulation. Aucune réservation n’a été annulée.',
      });
    for (const booking of bookings) assertBookingCancellationState(booking);
    await refundTripCancellationTokens(
      manager,
      driverId,
      bookings,
      refundTokens,
    );
    const cancelledAt = new Date();
    for (const booking of bookings) {
      releaseFirstTripSubsidyReservation(booking, trip);
      // Narrow fields only: do not overwrite position, declarations or payment receipts.
      await manager.update(
        Booking,
        { id: booking.id },
        {
          status: BookingStatus.CANCELLED,
          cancelledAt,
          paymentStatus: booking.paymentStatus,
          paidAt: booking.paidAt,
          grossPaymentAmount: booking.grossPaymentAmount,
          paymentAmount: booking.paymentAmount,
          firstTripSubsidyApplied: booking.firstTripSubsidyApplied,
          passengerPaymentRate: booking.passengerPaymentRate,
          zwangaSubsidyAmount: booking.zwangaSubsidyAmount,
        },
      );
    }
    await manager.update(
      Trip,
      { id, driverId },
      {
        id,
        status: TripStatus.CANCELLED,
        availableSeats: trip.totalSeats ?? trip.availableSeats,
      },
    );
    const notifications = tripCancellationNotifications(trip, bookings);
    for (let offset = 0; offset < notifications.length; offset += 100) {
      await enqueueTransactionalNotifications(
        manager,
        notifications.slice(offset, offset + 100),
      );
    }
    return { trip, previousStatus, bookings };
  });
}
