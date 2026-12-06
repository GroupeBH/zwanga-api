import type { Booking } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';

export interface BookingDecisionNotification {
  eventKey: string;
  userId: string;
  title: string;
  body: string;
  data: Record<string, string | number | boolean | null>;
}

/** All operations use the SAME transaction and its locked booking/trip.
 * No ORM manager, generic CRUD, network client or independent connection escapes. */
export interface BookingDecisionTransaction {
  readonly booking: Booking;
  readonly trip: Trip;
  hasApprovedPassengerKyc(): Promise<boolean>;
  acceptedSeatCount(excludeCurrentBooking?: boolean): Promise<number>;
  hasCompletedRide(): Promise<boolean>;
  hasOtherSubsidyReservation(): Promise<boolean>;
  saveBooking(): Promise<Booking>;
  saveTrip(): Promise<void>;
  setAvailableSeats(availableSeats: number): Promise<void>;
  enqueueResponse(notification: BookingDecisionNotification): Promise<void>;
}

export abstract class BookingDecisionRepository {
  /** Locks trip then booking; resolves only after COMMIT. */
  abstract withLockedBooking<T>(
    bookingId: string,
    work: (transaction: BookingDecisionTransaction) => Promise<T>,
  ): Promise<T>;
}
