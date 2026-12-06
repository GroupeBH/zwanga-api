import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import {
  AutomaticTripCompletionPatch,
  AutomaticTripCompletionRepository,
  TripDestinationPatch,
} from './automatic-trip-completion.repository';

@Injectable()
export class TypeOrmAutomaticTripCompletionRepository extends AutomaticTripCompletionRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Trip) private readonly trips: Repository<Trip>,
  ) {
    super();
  }
  findTrip(tripId: string): Promise<Trip | null> {
    return this.trips.findOne({ where: { id: tripId } });
  }
  findAcceptedBookings(tripId: string): Promise<Booking[]> {
    return this.bookings.find({
      where: { tripId, status: BookingStatus.ACCEPTED },
    });
  }
  async completePublishedTrip(
    tripId: string,
    patch: AutomaticTripCompletionPatch,
  ): Promise<boolean> {
    const result = await this.trips.update(
      { id: tripId, status: TripStatus.ACTIVE },
      { ...patch, id: tripId, status: TripStatus.COMPLETED },
    ); // The post-commit availability subscriber needs the affected trip id.
    return result.affected === 1;
  }
  async persistCompletedTrip(trip: Trip): Promise<void> {
    // Preserve the existing save/subscriber lifecycle after the winning update.
    await this.trips.save(trip);
  }
  async recordRequestDestination(
    tripId: string,
    patch: TripDestinationPatch,
  ): Promise<void> {
    await this.trips.update({ id: tripId }, patch);
  }
  async recordDestinationApproach(tripId: string, at: Date): Promise<void> {
    await this.trips.update(
      { id: tripId, status: TripStatus.ACTIVE },
      { destinationApproachNotifiedAt: at },
    );
  }
}
