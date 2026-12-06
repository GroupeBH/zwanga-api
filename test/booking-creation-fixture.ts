import type { DataSource } from 'typeorm';
import { Booking } from '../src/bookings/entities/booking.entity';
import { Trip } from '../src/trips/entities/trip.entity';
import { User } from '../src/users/entities/user.entity';
import { CreateBookingService } from '../src/bookings/commands/create-booking.service';
import { BookingCreationLocationService } from '../src/bookings/booking-creation-location.service';
import { TypeOrmBookingCreationRepository } from '../src/bookings/repositories/typeorm-booking-creation.repository';

/** Real creation and SQL transactions for opt-in integration fixtures; no .env or providers. */
export function bookingCreationFixture(db: DataSource) {
  const creationRepository = new TypeOrmBookingCreationRepository(
    db.getRepository(Booking),
    db.getRepository(Trip),
    db.getRepository(User),
  );
  const unavailable = async () => {
    throw new Error('External geocoding is disabled in this isolated fixture');
  };
  const values: Readonly<Record<string, string>> = {
    FIRST_TRIP_SUBSIDY_ENABLED: 'false',
    TRIP_PAYMENT_CURRENCY: 'CDF',
  };
  const creation = new CreateBookingService(
    creationRepository,
    new BookingCreationLocationService({
      geocode: unavailable,
      getDirections: unavailable,
    } as never),
    { get: (key: string) => values[key] } as never,
    {
      convertPointsToMoney: () => {
        throw new Error('Unexpected non-CDF conversion');
      },
    } as never,
  );
  return { creation, creationRepository };
}
