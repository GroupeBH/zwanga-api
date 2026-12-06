import type { Booking } from '../../bookings/entities/booking.entity';
import type { ArrivalPrompt } from '../../bookings/arrival-assistance.policy';
import type { Trip } from '../../trips/entities/trip.entity';
import type { RideDeclarations, RideStage } from '../ride-declaration.model';

export type RideDeclarationPatch = Partial<
  Pick<
    Booking,
    | 'status'
    | 'pickedUp'
    | 'pickedUpAt'
    | 'pickedUpConfirmedByPassenger'
    | 'pickedUpConfirmedAt'
    | 'pickupDetectionMethod'
    | 'droppedOff'
    | 'droppedOffAt'
    | 'droppedOffConfirmedByPassenger'
    | 'droppedOffConfirmedAt'
    | 'dropoffDetectionMethod'
  >
> & { rideDeclarations: RideDeclarations };

/** Valid only inside withLockedBooking; no ORM or external I/O escapes this port. */
export interface RideDeclarationTransaction {
  readonly booking: Booking;
  readonly trip: Trip;
  hasApprovedPassengerKyc(): Promise<boolean>;
  persist(
    patch: RideDeclarationPatch,
    stage: RideStage,
    acceptedPrompt?: ArrivalPrompt,
  ): Promise<void>;
}

export abstract class RideDeclarationRepository {
  abstract findIdentity(
    bookingId: string,
  ): Promise<Pick<Booking, 'id' | 'tripId' | 'passengerId'> | null>;
  abstract findBookingWithTrip(bookingId: string): Promise<Booking | null>;
  abstract findDriverTrip(
    tripId: string,
    driverId: string,
  ): Promise<Trip | null>;
  abstract findTripBookings(tripId: string): Promise<Booking[]>;
  abstract withLockedBooking<T>(
    bookingId: string,
    tripId: string,
    work: (transaction: RideDeclarationTransaction) => Promise<T>,
  ): Promise<T>;
}
