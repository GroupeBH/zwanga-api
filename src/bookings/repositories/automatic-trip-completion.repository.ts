import type { Booking } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';

export type TripDestinationPatch = Pick<
  Trip,
  'destinationApproachNotifiedAt' | 'destinationReachedAt'
>;
export type AutomaticTripCompletionPatch = Pick<Trip, 'completedAt'> &
  Partial<TripDestinationPatch>;

export abstract class AutomaticTripCompletionRepository {
  abstract findTrip(tripId: string): Promise<Trip | null>;
  abstract findAcceptedBookings(tripId: string): Promise<Booking[]>;
  abstract completePublishedTrip(
    tripId: string,
    patch: AutomaticTripCompletionPatch,
  ): Promise<boolean>;
  abstract persistCompletedTrip(trip: Trip): Promise<void>;
  abstract recordRequestDestination(
    tripId: string,
    patch: TripDestinationPatch,
  ): Promise<void>;
  abstract recordDestinationApproach(tripId: string, at: Date): Promise<void>;
}
