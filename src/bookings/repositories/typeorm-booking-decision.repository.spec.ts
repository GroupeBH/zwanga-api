import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { TypeOrmBookingDecisionRepository } from './typeorm-booking-decision.repository';

function fixture() {
  const events: string[] = [];
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
  } as Booking;
  const trip = { id: 'trip', driverId: 'driver' } as Trip;
  const aggregate = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawOne: jest.fn().mockResolvedValue({ seats: '2' }),
  };
  const outbox = {
    insert: jest.fn().mockReturnThis(),
    into: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    onConflict: jest.fn().mockReturnThis(),
    execute: jest.fn(async () => {
      events.push('outbox');
    }),
  };
  const bookings = {
    findOne: jest.fn(async () => {
      events.push('booking-lock');
      return booking;
    }),
    save: jest.fn(async (value) => value),
    count: jest.fn().mockResolvedValue(0),
    createQueryBuilder: jest.fn(() => aggregate),
  };
  const trips = {
    findOne: jest.fn(async () => {
      events.push('trip-lock');
      return trip;
    }),
    save: jest.fn(),
    update: jest.fn(),
  };
  const users = {
    findOne: jest
      .fn()
      .mockResolvedValue({ kycDocuments: [{ status: KycStatus.APPROVED }] }),
  };
  const manager = {
    getRepository: jest.fn((entity) =>
      entity === Booking ? bookings : entity === Trip ? trips : users,
    ),
    createQueryBuilder: jest.fn(() => outbox),
  };
  const root = {
    findOne: jest.fn().mockResolvedValue({ id: 'booking', tripId: 'trip' }),
    manager: {
      transaction: jest.fn(async (work) => {
        events.push('begin');
        const result = await work(manager);
        events.push('commit');
        return result;
      }),
    },
  };
  return {
    booking,
    trip,
    events,
    aggregate,
    outbox,
    bookings,
    trips,
    users,
    manager,
    root,
    repository: new TypeOrmBookingDecisionRepository(root as any),
  };
}

describe('booking decision transaction repository', () => {
  it('discovers the identity, locks trip then booking, and binds all operations to one manager', async () => {
    const f = fixture();
    const notice = {
      eventKey: 'booking-response:booking:accepted',
      userId: 'passenger',
      title: 'Test',
      body: 'Test',
      data: { type: 'booking_response' },
    };
    const result = await f.repository.withLockedBooking(
      'booking',
      async (tx) => {
        expect(tx.booking).toBe(f.booking);
        expect(tx.trip).toBe(f.trip);
        expect(await tx.hasApprovedPassengerKyc()).toBe(true);
        expect(await tx.acceptedSeatCount(true)).toBe(2);
        expect(await tx.hasCompletedRide()).toBe(false);
        expect(await tx.hasOtherSubsidyReservation()).toBe(false);
        await tx.enqueueResponse(notice);
        await tx.saveTrip();
        await tx.setAvailableSeats(2);
        return tx.saveBooking();
      },
    );
    expect(result).toBe(f.booking);
    expect(f.events).toEqual([
      'begin',
      'trip-lock',
      'booking-lock',
      'outbox',
      'commit',
    ]);
    expect(f.root.findOne).toHaveBeenCalledTimes(1);
    expect(f.root.findOne).toHaveBeenCalledWith({
      where: { id: 'booking' },
      select: { id: true, tripId: true },
    });
    expect(f.root.manager.transaction).toHaveBeenCalledTimes(1);
    expect(f.trips.findOne).toHaveBeenCalledWith({
      where: { id: 'trip' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(f.bookings.findOne).toHaveBeenCalledWith({
      where: { id: 'booking', tripId: 'trip' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(f.users.findOne).toHaveBeenCalledWith({
      where: { id: 'passenger' },
      relations: ['kycDocuments'],
    });
    expect(f.manager.getRepository).toHaveBeenCalledWith(User);
    expect(f.aggregate.where).toHaveBeenCalledWith('booking.tripId = :tripId', {
      tripId: 'trip',
    });
    expect(f.aggregate.andWhere).toHaveBeenCalledWith(
      'booking.status = :status',
      { status: BookingStatus.ACCEPTED },
    );
    expect(f.aggregate.andWhere).toHaveBeenCalledWith(
      'booking.id != :excludedBookingId',
      { excludedBookingId: 'booking' },
    );
    for (const [options] of f.bookings.count.mock.calls) {
      for (const where of Array.isArray(options.where)
        ? options.where
        : [options.where]) {
        expect(where.passengerId).toBe('passenger');
        expect(where.id).toMatchObject({ _type: 'not', _value: 'booking' });
      }
    }
    expect(f.bookings.count.mock.calls[0][0].where).toHaveLength(4);
    expect(f.bookings.count.mock.calls[1][0].where).toMatchObject({
      firstTripSubsidyApplied: true,
      status: { _type: 'not' },
    });
    expect(f.outbox.values).toHaveBeenCalledWith(
      expect.objectContaining({ ...notice, fcmToken: '', status: 'pending' }),
    );
    expect(f.outbox.onConflict).toHaveBeenCalledWith('("eventKey") DO NOTHING');
    expect(f.trips.update).toHaveBeenCalledWith('trip', { availableSeats: 2 });
    expect(f.bookings.save).toHaveBeenCalledWith(f.booking);
  });
  it.each(['identity', 'trip', 'booking'])(
    'fails closed when the %s no longer exists',
    async (missing) => {
      const f = fixture();
      if (missing === 'identity') f.root.findOne.mockResolvedValue(null);
      if (missing === 'trip') f.trips.findOne.mockResolvedValue(null as any);
      if (missing === 'booking')
        f.bookings.findOne.mockResolvedValue(null as any);
      const work = jest.fn();
      await expect(
        f.repository.withLockedBooking('booking', work),
      ).rejects.toThrow('non trouv');
      expect(work).not.toHaveBeenCalled();
      expect(f.outbox.execute).not.toHaveBeenCalled();
    },
  );
  it('counts all accepted bookings for recomputation, without excluding the current booking', async () => {
    const f = fixture();
    await f.repository.withLockedBooking('booking', (tx) =>
      tx.acceptedSeatCount(),
    );
    expect(f.aggregate.andWhere).toHaveBeenCalledTimes(1);
  });
  it('does not swallow a transaction failure', async () => {
    const f = fixture();
    await expect(
      f.repository.withLockedBooking('booking', async () => {
        throw Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(f.events).not.toContain('commit');
  });
  it('does not start a query for a missing identifier', async () => {
    const f = fixture();
    await expect(f.repository.withLockedBooking('', jest.fn())).rejects.toThrow(
      'Réservation',
    );
    expect(f.root.findOne).not.toHaveBeenCalled();
  });
});
