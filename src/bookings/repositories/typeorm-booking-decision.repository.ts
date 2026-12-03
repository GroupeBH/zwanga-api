import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { enqueueTransactionalNotification } from '../../notifications/transactional-notification';
import { RELEASED_SUBSIDY_STATUSES } from '../booking-subsidy.policy';
import {
  BookingDecisionRepository,
  BookingDecisionTransaction,
} from './booking-decision.repository';

@Injectable()
export class TypeOrmBookingDecisionRepository extends BookingDecisionRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
  ) {
    super();
  }

  async withLockedBooking<T>(
    bookingId: string,
    work: (transaction: BookingDecisionTransaction) => Promise<T>,
  ): Promise<T> {
    if (!bookingId) throw new NotFoundException('Réservation non trouvée');
    // Only discover the lock key here. Never authorize/mutate from this snapshot.
    const identity = await this.bookings.findOne({
      where: { id: bookingId },
      select: { id: true, tripId: true },
    });
    if (!identity) throw new NotFoundException('Réservation non trouvée');
    return this.bookings.manager.transaction(async (manager) => {
      const bookings = manager.getRepository(Booking);
      const trips = manager.getRepository(Trip);
      const trip = await trips.findOne({
        where: { id: identity.tripId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!trip) throw new NotFoundException('Trajet non trouvé');
      const booking = await bookings.findOne({
        where: { id: bookingId, tripId: trip.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!booking) throw new NotFoundException('Réservation non trouvée');
      const otherPassengerBookings = {
        passengerId: booking.passengerId,
        id: Not(booking.id),
      };
      return work({
        booking,
        trip,
        hasApprovedPassengerKyc: async () => {
          const passenger = await manager.getRepository(User).findOne({
            where: { id: booking.passengerId },
            relations: ['kycDocuments'],
          });
          return Boolean(
            passenger?.kycDocuments?.some(
              (document) => document.status === KycStatus.APPROVED,
            ),
          );
        },
        acceptedSeatCount: async (excludeCurrentBooking = false) => {
          const query = bookings
            .createQueryBuilder('booking')
            .select('COALESCE(SUM(booking.numberOfSeats), 0)', 'seats')
            .where('booking.tripId = :tripId', { tripId: trip.id })
            .andWhere('booking.status = :status', {
              status: BookingStatus.ACCEPTED,
            });
          if (excludeCurrentBooking)
            query.andWhere('booking.id != :excludedBookingId', {
              excludedBookingId: booking.id,
            });
          const result = await query.getRawOne<{
            seats: string | number | null;
          }>();
          return Number(result?.seats ?? 0);
        },
        hasCompletedRide: async () =>
          (await bookings.count({
            where: [
              { ...otherPassengerBookings, status: BookingStatus.COMPLETED },
              { ...otherPassengerBookings, droppedOff: true },
              {
                ...otherPassengerBookings,
                droppedOffConfirmedByPassenger: true,
              },
              {
                ...otherPassengerBookings,
                paymentStatus: BookingPaymentStatus.SUCCEEDED,
              },
            ],
          })) > 0,
        hasOtherSubsidyReservation: async () =>
          (await bookings.count({
            where: {
              ...otherPassengerBookings,
              firstTripSubsidyApplied: true,
              status: Not(In(RELEASED_SUBSIDY_STATUSES)),
            },
          })) > 0,
        saveBooking: () => bookings.save(booking),
        saveTrip: async () => {
          await trips.save(trip);
        },
        setAvailableSeats: async (availableSeats) => {
          await trips.update(trip.id, { availableSeats });
        },
        enqueueResponse: (notification) =>
          enqueueTransactionalNotification(manager, notification),
      });
    });
  }
}
