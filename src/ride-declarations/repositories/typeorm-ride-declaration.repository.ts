import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Booking, BookingStatus } from '../../bookings/entities/booking.entity';
import { releaseDropoffSeats } from '../../bookings/release-dropoff-seats';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import {
  RideDeclarationRepository,
  RideDeclarationTransaction,
} from './ride-declaration.repository';

@Injectable()
export class TypeOrmRideDeclarationRepository extends RideDeclarationRepository {
  constructor(private readonly db: DataSource) {
    super();
  }

  findIdentity(bookingId: string) {
    return this.db.getRepository(Booking).findOne({
      where: { id: bookingId },
      select: { id: true, tripId: true, passengerId: true },
    });
  }

  findBookingWithTrip(bookingId: string) {
    return this.db
      .getRepository(Booking)
      .createQueryBuilder('b')
      .addSelect('b.rideDeclarations')
      .innerJoinAndSelect('b.trip', 'trip')
      .where('b.id = :bookingId', { bookingId })
      .getOne();
  }

  findDriverTrip(tripId: string, driverId: string) {
    return this.db.getRepository(Trip).findOneBy({ id: tripId, driverId });
  }

  findTripBookings(tripId: string) {
    return this.db
      .getRepository(Booking)
      .createQueryBuilder('b')
      .addSelect('b.rideDeclarations')
      .where('b.tripId = :tripId', { tripId })
      .getMany();
  }

  withLockedBooking<T>(
    bookingId: string,
    tripId: string,
    work: (transaction: RideDeclarationTransaction) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (manager) => {
      // Same order as cancellation/interruption. Never acquire the booking first.
      const trip = await manager.findOne(Trip, {
        where: { id: tripId },
        lock: { mode: 'pessimistic_write' },
      });
      const booking = await manager
        .getRepository(Booking)
        .createQueryBuilder('b')
        .addSelect(['b.rideDeclarations', 'b.rideEffectsPending'])
        .where('b.id = :bookingId AND b.tripId = :tripId', {
          bookingId,
          tripId,
        })
        .setLock('pessimistic_write')
        .getOne();
      if (!trip || !booking)
        throw new NotFoundException('Réservation introuvable.');
      return work({
        trip,
        booking,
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
        persist: async (patch, stage, acceptedPrompt) => {
          await manager.update(Booking, booking.id, {
            ...patch,
            rideEffectsPending: [
              ...new Set([...(booking.rideEffectsPending ?? []), stage]),
            ],
            rideEffectsVersion: () => '"rideEffectsVersion" + 1',
            // New work must not release another worker's unexpired lease.
            rideEffectsRetryAt: () =>
              'GREATEST(COALESCE("rideEffectsRetryAt", CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)',
          });
          if (acceptedPrompt) {
            // arrivalPrompt is update:false for ordinary saves. Its acceptance and
            // the declaration/follow-up marker must commit or roll back together.
            await manager.query(
              'UPDATE bookings SET "arrivalPrompt"=$2::jsonb WHERE id=$1',
              [booking.id, JSON.stringify(acceptedPrompt)],
            );
          }
          if (stage === 'dropoff' && booking.status === BookingStatus.ACCEPTED &&
              patch.status === BookingStatus.COMPLETED && patch.droppedOff) {
            await releaseDropoffSeats(manager, trip, booking.numberOfSeats);
          }
        },
      });
    });
  }
}
