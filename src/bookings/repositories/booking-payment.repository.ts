import type { Booking } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';

/** Operations bound to the freshly locked booking and the same transaction. */
export interface BookingPaymentTransaction {
  readonly booking: Booking;
  flagPaymentConflict(paymentId: string): Promise<void>;
  findTrip(): Promise<Trip | null>;
  hasCompletedRide(): Promise<boolean>;
  hasOtherSubsidyReservation(): Promise<boolean>;
  save(): Promise<Booking>;
  saveWithSubsidyFallback(trip: Trip): Promise<Booking>;
}

export interface BookingPaymentIdentity {
  id: string;
  reference: string;
  relatedEntityId?: string | null;
}

/** No ORM manager or provider I/O crosses this persistence boundary. */
export abstract class BookingPaymentRepository {
  abstract findLinkedBooking(
    payment: BookingPaymentIdentity,
    passengerId?: string,
  ): Promise<Booking | null>;
  abstract withLockedBooking(
    bookingId: string,
    work: (transaction: BookingPaymentTransaction) => Promise<Booking>,
  ): Promise<Booking>;
}
