import type { Booking } from '../entities/booking.entity';

/** Narrow persistence port: observations never confirm boarding, arrival or payment. */
export abstract class RideAwarenessRepository {
  abstract findPassengerBooking(
    bookingId: string,
    passengerId: string,
  ): Promise<Booking | null>;
  abstract distanceToDestination(
    bookingId: string,
  ): Promise<number | string | null | undefined>;
  abstract claimDestinationApproach(
    bookingId: string,
    at: Date,
  ): Promise<boolean>;
  abstract claimDestinationProximity(bookingId: string): Promise<boolean>;
}
