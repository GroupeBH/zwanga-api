import { logCommittedReview, requirePaymentReview } from '../../payments/payment-review.repository';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository } from 'typeorm';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { RELEASED_SUBSIDY_STATUSES } from '../booking-subsidy.policy';
import { resetFirstTripSubsidyReservation } from '../booking-fare.policy';
import {
  BookingPaymentRepository,
  type BookingPaymentIdentity,
  type BookingPaymentTransaction,
} from './booking-payment.repository';

@Injectable()
export class TypeOrmBookingPaymentRepository extends BookingPaymentRepository {
  private readonly logger = new Logger(TypeOrmBookingPaymentRepository.name);
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    private readonly dataSource: DataSource,
  ) {
    super();
  }

  findLinkedBooking(payment: BookingPaymentIdentity, passengerId?: string) {
    const withPassenger = <T extends Record<string, unknown>>(where: T) =>
      passengerId ? { ...where, passengerId } : where;
    return this.bookings.findOne({
      where: [
        withPassenger({ paymentTransactionId: payment.id }),
        withPassenger({ paymentReference: payment.reference }),
        ...(payment.relatedEntityId
          ? [withPassenger({ id: payment.relatedEntityId })]
          : []),
      ],
      relations: ['trip', 'passenger'],
      order: { createdAt: 'DESC' },
    });
  }

  async withLockedBooking(
    bookingId: string,
    work: (transaction: BookingPaymentTransaction) => Promise<Booking>,
  ) {
    let flaggedPaymentId: string | undefined;
    const result = await this.dataSource.transaction(async (manager) => {
      const booking = await manager.findOne(Booking, {
        where: { id: bookingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!booking) throw new NotFoundException('Réservation non trouvée');
      return work({
        booking,
        // Preserve the existing lock scope: booking write lock, trip read only.
        flagPaymentConflict: async (id) => {
          if (await requirePaymentReview(manager, id, 'BOOKING_PAYMENT_CONFLICT'))
            flaggedPaymentId = id;
        },
        findTrip: () =>
          manager.findOne(Trip, { where: { id: booking.tripId } }),
        hasCompletedRide: async () => {
          if (!booking.passengerId) return false;
          const where = {
            passengerId: booking.passengerId,
            ...(booking.id ? { id: Not(booking.id) } : {}),
          };
          return (
            (await manager.count(Booking, {
              where: [
                { ...where, status: BookingStatus.COMPLETED },
                { ...where, droppedOff: true },
                { ...where, droppedOffConfirmedByPassenger: true },
                { ...where, paymentStatus: BookingPaymentStatus.SUCCEEDED },
              ],
            })) > 0
          );
        },
        hasOtherSubsidyReservation: async () =>
          (await manager.count(Booking, {
            where: {
              passengerId: booking.passengerId,
              ...(booking.id ? { id: Not(booking.id) } : {}),
              firstTripSubsidyApplied: true,
              status: Not(In(RELEASED_SUBSIDY_STATUSES)),
            },
          })) > 0,
        save: () => manager.save(booking),
        saveWithSubsidyFallback: (trip) =>
          this.saveWithSubsidyFallback(manager, booking, trip),
      });
    });
    if (flaggedPaymentId) logCommittedReview(flaggedPaymentId, 'BOOKING_PAYMENT_CONFLICT');
    return result;
  }

  private async saveWithSubsidyFallback(
    manager: EntityManager,
    booking: Booking,
    trip: Trip,
  ): Promise<Booking> {
    try {
      // Preserve the savepoint: a uniqueness violation must not abort the parent transaction.
      return await (booking.firstTripSubsidyApplied
        ? manager.transaction((inner) => inner.save(booking))
        : manager.save(booking));
    } catch (error) {
      if (
        !booking.firstTripSubsidyApplied ||
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== '23505'
      )
        throw error;
      this.logger.warn(
        `First-trip subsidy race detected for passenger ${booking.passengerId}; booking ${booking.id} will use the full fare`,
      );
      resetFirstTripSubsidyReservation(booking, trip);
      return manager.save(booking);
    }
  }
}
