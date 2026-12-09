import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Booking } from '../entities/booking.entity';
import { cancelBookingBeforePickup, cancelBookingAsAdminBeforePickup } from '../cancel-booking';
import { releaseFirstTripSubsidyReservation } from '../booking-fare.policy';
import { BookingCancellationRepository } from './booking-cancellation.repository';

@Injectable()
export class TypeOrmBookingCancellationRepository extends BookingCancellationRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
  ) {
    super();
  }

  findContext(bookingId: string): Promise<Booking | null> {
    return this.bookings.findOne({
      where: { id: bookingId },
      relations: ['passenger', 'trip', 'trip.driver'],
    });
  }

  cancelAsAdminBeforePickup(bookingId: string, adminId: string) {
    return cancelBookingAsAdminBeforePickup(this.bookings, bookingId, adminId,
      releaseFirstTripSubsidyReservation);
  }

  cancelBeforePickup(bookingId: string, userId: string) {
    // Keep the established transaction script and its lock order. The callback
    // only adjusts the in-memory fare, saved in the SAME transaction.
    return cancelBookingBeforePickup(
      this.bookings,
      bookingId,
      userId,
      releaseFirstTripSubsidyReservation,
    );
  }
}
