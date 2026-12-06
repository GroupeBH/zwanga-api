import type { Booking } from '../entities/booking.entity';
import type { HistoryPageQuery } from '../../common/history-page';

export interface BookingHistoryPage {
  data: Booking[];
  nextCursor: string | null;
}

/** Internal read port. No writes, cache, HTTP errors or external side effects. */
export abstract class BookingReadRepository {
  abstract passengerHistory(
    passengerId: string,
    options: HistoryPageQuery,
  ): Promise<BookingHistoryPage>;
  abstract passengerTrip(
    passengerId: string,
    tripId: string,
  ): Promise<Booking[]>;
  abstract passengerBookings(
    passengerId: string,
    activityOnly: boolean,
  ): Promise<Booking[]>;
  abstract driverOwnsTrip(tripId: string, driverId: string): Promise<boolean>;
  abstract tripBookings(tripId: string): Promise<Booking[]>;
  abstract viewerOwnsBooking(id: string, viewerId: string): Promise<boolean>;
  abstract bookingDetail(id: string): Promise<Booking | null>;
}
