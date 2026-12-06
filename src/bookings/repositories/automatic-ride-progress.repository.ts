import type { Booking } from '../entities/booking.entity';

export type AutomaticDropoffPatch = Pick<
  Booking,
  | 'pickedUp'
  | 'pickedUpAt'
  | 'passengerDestinationApproachNotifiedAt'
  | 'droppedOff'
  | 'droppedOffAt'
  | 'dropoffDetectionMethod'
  | 'status'
>;

export abstract class AutomaticRideProgressRepository {
  abstract findBookings(tripId: string): Promise<Booking[]>;
  abstract enqueue(tripId: string): Promise<void>;
  abstract confirmDropoff(
    bookingId: string,
    patch: AutomaticDropoffPatch,
    expectedDestination: Booking['passengerDestinationPoint'],
  ): Promise<boolean>;
}
