import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Equal, IsNull, Raw, Repository } from 'typeorm';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { NO_RIDE_DISPUTE_SQL } from '../../ride-declarations/ride-declaration.policy';
import {
  AutomaticAbsencePatch,
  AutomaticBoardingRepository,
  AutomaticPickupPatch,
} from './automatic-boarding.repository';

@Injectable()
export class TypeOrmAutomaticBoardingRepository extends AutomaticBoardingRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {
    super();
  }

  async hasApprovedPassengerKyc(passengerId: string): Promise<boolean> {
    const passenger = await this.users.findOne({
      where: { id: passengerId },
      relations: ['kycDocuments'],
    });
    return Boolean(
      passenger?.kycDocuments?.some(
        (document) => document.status === KycStatus.APPROVED,
      ),
    );
  }

  async markDriverArrived(bookingId: string, at: Date): Promise<void> {
    await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        driverPickupArrivedAt: IsNull(),
      },
      { driverPickupArrivedAt: at },
    );
  }

  async confirmPickup(
    booking: Pick<Booking, 'id' | 'tripId' | 'passengerId' | 'numberOfSeats' | 'status' | 'paymentStatus'>,
    patch: AutomaticPickupPatch,
  ): Promise<boolean> {
    if (booking.status !== BookingStatus.ACCEPTED && booking.status !== BookingStatus.NO_SHOW) return false;
    return this.bookings.manager.transaction(async manager => {
      // Same lock order as seat allocation and dropoff. A no-show may have lost its seat.
      const trip = await manager.findOne(Trip, {
        where: { id: booking.tripId }, lock: { mode: 'pessimistic_write' },
      });
      if (!trip || trip.status !== TripStatus.ACTIVE) return false;
      let remaining: number | undefined;
      if (booking.status === BookingStatus.NO_SHOW) {
        const free = trip.totalSeats == null ? trip.availableSeats : trip.totalSeats -
          (await manager.sum(Booking, 'numberOfSeats', { tripId: trip.id, status: BookingStatus.ACCEPTED }) ?? 0);
        if (free < booking.numberOfSeats) return false;
        remaining = free - booking.numberOfSeats;
      }
      const result = await manager.update(Booking, {
        id: booking.id, tripId: booking.tripId, passengerId: booking.passengerId,
        status: booking.status, numberOfSeats: booking.numberOfSeats,
        paymentStatus: booking.paymentStatus,
        pickedUp: false, droppedOff: false, isGuestRide: false,
        rideDeclarations: Raw(NO_RIDE_DISPUTE_SQL),
      }, patch);
      if (result.affected !== 1) return false;
      if (remaining !== undefined) await manager.update(Trip, trip.id, { availableSeats: remaining });
      return true;
    });
  }

  async markAbsence(
    bookingId: string,
    passengerRecordedAt: Date | null,
    patch: AutomaticAbsencePatch,
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        pickedUp: false,
        passengerLastLocationUpdateAt: passengerRecordedAt
          ? Equal(passengerRecordedAt)
          : IsNull(),
        rideDeclarations: Raw(
          (column) =>
            `${NO_RIDE_DISPUTE_SQL(column)} AND NOT (${column} ? 'pickup')`,
        ),
      },
      patch,
    );
    return result.affected === 1;
  }
}
