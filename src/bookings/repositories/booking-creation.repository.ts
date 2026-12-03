import type { Booking } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';

/** Scoped operations share the transaction, account locks and locked trip. */
export interface BookingCreationTransaction {
  readonly trip: Trip;
  hasActiveBooking(): Promise<boolean>;
  hasApprovedPassengerKyc(): Promise<boolean>;
  acceptedSeatCount(): Promise<number>;
  setAvailableSeats(seats: number): Promise<void>;
  validateSelection(): Promise<void>;
  saveBooking(booking: Booking): Promise<Booking>;
  selected(booking: Booking): Promise<void>;
}

/** Domain-specific port: no generic CRUD or ORM transaction escapes. */
export abstract class BookingCreationRepository {
  abstract readonly preAccepted: boolean;
  abstract findTrip(tripId: string): Promise<Trip | null>;
  abstract findActiveBooking(
    tripId: string,
    passengerId: string,
  ): Promise<Booking | null>;
  abstract hasApprovedPassengerKyc(passengerId: string): Promise<boolean>;
  abstract hasCompletedRide(booking: Booking): Promise<boolean>;
  abstract hasOtherSubsidyReservation(booking: Booking): Promise<boolean>;
  abstract newBooking(values: Partial<Booking>): Booking;
  abstract withBookableTrip(
    snapshot: Trip,
    passengerId: string,
    seats: number,
    work: (transaction: BookingCreationTransaction) => Promise<Booking>,
  ): Promise<Booking>;
}
