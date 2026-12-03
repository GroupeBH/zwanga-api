import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Raw, Repository } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { readRideProgressBookings } from '../read-ride-progress';
import { enqueueRideProgress } from '../../tracking/ride-progress-queue';
import { NO_RIDE_DISPUTE_SQL } from '../../ride-declarations/ride-declaration.policy';
import {
  AutomaticRideProgressRepository,
  AutomaticDropoffPatch,
} from './automatic-ride-progress.repository';

@Injectable()
export class TypeOrmAutomaticRideProgressRepository extends AutomaticRideProgressRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    private readonly db: DataSource,
  ) {
    super();
  }

  findBookings(tripId: string) {
    // Preserve fresh batched projections and the shared SQL budget; never cache rows.
    return readRideProgressBookings(this.bookings, tripId);
  }

  async enqueue(tripId: string): Promise<void> {
    await enqueueRideProgress(this.db, tripId);
  }

  async confirmDropoff(
    bookingId: string,
    patch: AutomaticDropoffPatch,
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        droppedOff: false,
        rideDeclarations: Raw(NO_RIDE_DISPUTE_SQL),
      },
      patch,
    );
    return result.affected === 1;
  }
}
