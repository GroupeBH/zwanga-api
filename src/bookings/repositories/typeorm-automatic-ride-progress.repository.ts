import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Raw, Repository } from 'typeorm';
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
    expectedDestination: Booking['passengerDestinationPoint'],
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        droppedOff: false,
        rideDeclarations: Raw(NO_RIDE_DISPUTE_SQL),
        // Recheck passenger evidence in the winning write, not only the GPS
        // evaluator snapshot. A driver cannot complete a distant passenger.
        passengerLastLocationUpdateAt: Raw((column) =>
          `${column} BETWEEN CURRENT_TIMESTAMP - INTERVAL '90 seconds' AND CURRENT_TIMESTAMP + INTERVAL '5 seconds'`),
        passengerCurrentLocation: Raw((column) =>
          `ST_DWithin(${column}, COALESCE("passengerDestinationPoint", (SELECT t."arrivalPoint" FROM trips t WHERE t.id = "bookings"."tripId")), 40)`),
        // Compare in the winning UPDATE, not in a separate read: a route
        // change can commit while the evaluator is awaiting GPS history.
        passengerDestinationPoint: expectedDestination
          ? Raw(
              (column) => `ST_Equals(CAST(${column} AS geometry), ST_SetSRID(ST_GeomFromGeoJSON(:dropoffDestination), 4326))`,
              { dropoffDestination: JSON.stringify(expectedDestination) },
            )
          : IsNull(),
      },
      patch,
    );
    return result.affected === 1;
  }
}
