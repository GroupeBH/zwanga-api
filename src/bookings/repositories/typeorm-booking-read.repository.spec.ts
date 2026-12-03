import { In } from 'typeorm';
import { TypeOrmBookingReadRepository } from './typeorm-booking-read.repository';
import { selectBookingHistory } from '../booking-history';
import { TripInterruptionStatus } from '../../trips/entities/trip-interruption.entity';

jest.mock('../booking-history', () => ({ selectBookingHistory: jest.fn() }));

const fixture = () => {
  const bookings = {
    find: jest.fn().mockResolvedValue([]),
    findOne: jest.fn(),
    exists: jest.fn(),
  };
  const trips = { findOne: jest.fn() };
  const passengers = { find: jest.fn().mockResolvedValue([]) };
  const drivers = { find: jest.fn().mockResolvedValue([]) };
  const repository = new TypeOrmBookingReadRepository(
    bookings as any,
    trips as any,
    passengers as any,
    drivers as any,
  );
  return { repository, bookings, trips, passengers, drivers };
};

describe('booking read persistence adapter', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps cursor order and the passenger filter during page hydration', async () => {
    const { repository, bookings, passengers, drivers } = fixture();
    jest
      .mocked(selectBookingHistory)
      .mockResolvedValue({ ids: ['b', 'a'], nextCursor: 'next' });
    bookings.find.mockResolvedValue([
      { id: 'a', tripId: 't' },
      { id: 'b', tripId: 't' },
    ]);
    const page = await repository.passengerHistory('owner', { limit: 2 });
    expect(selectBookingHistory).toHaveBeenCalledWith(bookings, 'owner', {
      limit: 2,
    });
    expect(bookings.find).toHaveBeenCalledWith({
      where: { passengerId: 'owner', id: In(['b', 'a']) },
      relations: ['trip', 'trip.driver', 'trip.vehicle'],
    });
    expect(page.data.map((row) => row.id)).toEqual(['b', 'a']);
    expect(page.nextCursor).toBe('next');
    expect(passengers.find).toHaveBeenCalledTimes(1);
    expect(drivers.find).toHaveBeenCalledTimes(1);
  });

  it('does not broaden an empty history into an unrestricted query', async () => {
    const { repository, bookings, passengers, drivers } = fixture();
    jest
      .mocked(selectBookingHistory)
      .mockResolvedValue({ ids: [], nextCursor: null });
    expect(await repository.passengerHistory('owner', {})).toEqual({
      data: [],
      nextCursor: null,
    });
    expect(bookings.find).not.toHaveBeenCalled();
    expect(passengers.find).not.toHaveBeenCalled();
    expect(drivers.find).not.toHaveBeenCalled();
  });

  it('loads interruptions in two batches and retains the newest request for each booking/trip', async () => {
    const { repository, bookings, passengers, drivers } = fixture();
    bookings.find.mockResolvedValue(
      Array.from({ length: 30 }, (_, i) => ({
        id: `b${i}`,
        tripId: 't',
        trip: { id: 't' },
      })),
    );
    const newestPassenger = { id: 'p-new', bookingId: 'b0' };
    const newestDriver = { id: 'd-new', tripId: 't' };
    passengers.find.mockResolvedValue([
      newestPassenger,
      { id: 'p-old', bookingId: 'b0' },
    ]);
    drivers.find.mockResolvedValue([
      newestDriver,
      { id: 'd-old', tripId: 't' },
    ]);
    const rows = await repository.tripBookings('t');
    expect(passengers.find).toHaveBeenCalledTimes(1);
    expect(drivers.find).toHaveBeenCalledTimes(1);
    expect(passengers.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          bookingId: In(rows.map((row) => row.id)),
          status: TripInterruptionStatus.PENDING,
        },
        order: { createdAt: 'DESC' },
      }),
    );
    expect(drivers.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tripId: In(['t']),
          status: In([
            TripInterruptionStatus.PENDING,
            TripInterruptionStatus.CONFIRMED,
          ]),
        },
        relations: ['confirmations', 'confirmations.passenger'],
      }),
    );
    expect(rows[0].interruptionRequest).toBe(newestPassenger);
    expect(rows[1].interruptionRequest).toBeNull();
    expect(
      rows.every(
        (row) =>
          row.tripInterruptionRequest === newestDriver &&
          row.trip.interruptionRequest === newestDriver,
      ),
    ).toBe(true);
  });

  it('does not query ownership without an identity', async () => {
    const { repository, bookings, trips } = fixture();
    expect(await repository.viewerOwnsBooking('b', '')).toBe(false);
    expect(await repository.driverOwnsTrip('t', '')).toBe(false);
    expect(bookings.exists).not.toHaveBeenCalled();
    expect(trips.findOne).not.toHaveBeenCalled();
  });

  it('returns null without hydration for a missing booking', async () => {
    const { repository, bookings, passengers, drivers } = fixture();
    bookings.findOne.mockResolvedValue(null);
    expect(await repository.bookingDetail('missing')).toBeNull();
    expect(passengers.find).not.toHaveBeenCalled();
    expect(drivers.find).not.toHaveBeenCalled();
  });
});
