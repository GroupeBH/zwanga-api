import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Raw, Repository } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { releaseDropoffSeats } from '../release-dropoff-seats';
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
    booking: Pick<Booking, 'id' | 'tripId' | 'numberOfSeats'>,
    patch: AutomaticDropoffPatch,
    expectedDestination: Booking['passengerDestinationPoint'],
  ): Promise<boolean> {
    return this.db.transaction(async (manager) => {
      const trip = await manager.findOne(Trip, {
        where: { id: booking.tripId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!trip || trip.status !== TripStatus.ACTIVE) return false;
      const result = await manager.update(Booking,
        {
          id: booking.id,
          tripId: booking.tripId,
          numberOfSeats: booking.numberOfSeats,
          status: BookingStatus.ACCEPTED,
          isGuestRide: false,
          pickedUp: true,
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
            // ST_AsGeoJSON rounds to nine decimal places when progress is read.
            // One millimetre absorbs that round-trip without accepting a moved stop.
            ? Raw(
                (column) => `ST_DWithin(${column}, ST_SetSRID(ST_GeomFromGeoJSON(:dropoffDestination), 4326)::geography, 0.001)`,
                { dropoffDestination: JSON.stringify(expectedDestination) },
              )
            : IsNull(),
        },
        patch,
      );
      if (result.affected !== 1) return false;
      await releaseDropoffSeats(manager, trip, booking.numberOfSeats);
      return true;
    });
  }
}
