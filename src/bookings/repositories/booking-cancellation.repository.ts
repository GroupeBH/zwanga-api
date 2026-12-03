import type { Booking, BookingStatus } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';

export interface CommittedBookingCancellation {
  booking: Booking;
  trip: Trip;
  oldStatus: BookingStatus;
}

/** Internal command port, not a generic CRUD API. */
export abstract class BookingCancellationRepository {
  abstract findContext(bookingId: string): Promise<Booking | null>;

  /** Recheck ownership and ride declarations under trip -> booking locks.
   * Resolve only after commit; never refund, publish or invalidate caches here. */
  abstract cancelBeforePickup(
    bookingId: string,
    userId: string,
  ): Promise<CommittedBookingCancellation>;
}
