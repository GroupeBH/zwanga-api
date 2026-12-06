import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { TypeOrmBookingCancellationRepository } from './typeorm-booking-cancellation.repository';

function fixture() {
  const events: string[] = [];
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
    firstTripSubsidyApplied: true,
    grossPaymentAmount: 5000,
    paymentAmount: 2000,
    passengerPaymentRate: 0.4,
    zwangaSubsidyAmount: 3000,
  } as Booking;
  const trip = { id: 'trip', driverId: 'driver' } as Trip;
  const qb = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(async () => {
      events.push('booking-lock');
      return booking;
    }),
  };
  const manager = {
    findOne: jest.fn(async () => {
      events.push('trip-lock');
      return trip;
    }),
    getRepository: jest.fn(() => ({ createQueryBuilder: jest.fn(() => qb) })),
    save: jest.fn(async (_entity, row) => {
      events.push('save');
      return row;
    }),
  };
  const orm = {
    findOne: jest.fn().mockResolvedValue({ id: booking.id, tripId: trip.id }),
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
    qb,
    manager,
    orm,
    repository: new TypeOrmBookingCancellationRepository(orm as any),
  };
}

describe('TypeORM booking cancellation repository', () => {
  it('loads notification context with an exact booking ID', async () => {
    const f = fixture();
    await f.repository.findContext('booking');
    expect(f.orm.findOne).toHaveBeenCalledWith({
      where: { id: 'booking' },
      relations: ['passenger', 'trip', 'trip.driver'],
    });
  });

  it('preserves trip -> booking lock order and saves the released subsidy in the same transaction', async () => {
    const f = fixture();
    const result = await f.repository.cancelBeforePickup(
      'booking',
      'passenger',
    );
    expect(f.events).toEqual([
      'begin',
      'trip-lock',
      'booking-lock',
      'save',
      'commit',
    ]);
    expect(f.orm.manager.transaction).toHaveBeenCalledTimes(1);
    expect(f.orm.findOne).toHaveBeenCalledWith({
      where: { id: 'booking' },
      select: { id: true, tripId: true },
    });
    expect(f.manager.findOne).toHaveBeenCalledWith(Trip, {
      where: { id: 'trip' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(f.qb.addSelect).toHaveBeenCalledWith('booking.rideDeclarations');
    expect(f.qb.where).toHaveBeenCalledWith(
      'booking.id = :id AND booking.tripId = :tripId',
      { id: 'booking', tripId: 'trip' },
    );
    expect(f.qb.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(f.manager.save).toHaveBeenCalledWith(
      Booking,
      expect.objectContaining({
        status: BookingStatus.CANCELLED,
        cancelledAt: expect.any(Date),
        grossPaymentAmount: 5000,
        paymentAmount: 5000,
        firstTripSubsidyApplied: false,
        zwangaSubsidyAmount: 0,
        passengerPaymentRate: null,
      }),
    );
    expect(result).toEqual({
      booking: f.booking,
      trip: f.trip,
      oldStatus: BookingStatus.ACCEPTED,
    });
  });

  it.each([
    'pickedUp',
    'pickedUpAt',
    'pickedUpConfirmedByPassenger',
    'pickedUpConfirmedAt',
    'droppedOff',
    'droppedOffAt',
    'droppedOffConfirmedByPassenger',
    'droppedOffConfirmedAt',
  ])(
    'refuses a concurrent %s without changing the subsidy or saving',
    async (field) => {
      const f = fixture();
      Object.assign(f.booking, { [field]: true });
      await expect(
        f.repository.cancelBeforePickup('booking', 'passenger'),
      ).rejects.toMatchObject({
        response: { code: 'BOOKING_ALREADY_BOARDED' },
      });
      expect(f.manager.save).not.toHaveBeenCalled();
      expect(f.booking.firstTripSubsidyApplied).toBe(true);
    },
  );

  it.each(['driver', 'passenger'])(
    'reads hidden declarations by %s before authorizing cancellation',
    async (actor) => {
      const f = fixture();
      Object.assign(f.booking, {
        rideDeclarations: { pickup: { [actor]: { decision: 'confirm' } } },
      });
      await expect(
        f.repository.cancelBeforePickup('booking', 'passenger'),
      ).rejects.toMatchObject({
        response: { code: 'BOOKING_ALREADY_BOARDED' },
      });
      expect(f.manager.save).not.toHaveBeenCalled();
    },
  );

  it('rechecks ownership under the lock', async () => {
    const f = fixture();
    await expect(
      f.repository.cancelBeforePickup('booking', 'outsider'),
    ).rejects.toThrow('Accès refusé');
    expect(f.manager.save).not.toHaveBeenCalled();
  });

  it('propagates transaction/commit failure instead of returning a successful cancellation', async () => {
    const f = fixture();
    f.orm.manager.transaction.mockImplementation(async (work) => {
      await work(f.manager);
      throw Error('commit failed');
    });
    await expect(
      f.repository.cancelBeforePickup('booking', 'passenger'),
    ).rejects.toThrow('commit failed');
  });

  it('rejects a duplicate cancellation before a second save', async () => {
    const f = fixture();
    await f.repository.cancelBeforePickup('booking', 'passenger');
    await expect(
      f.repository.cancelBeforePickup('booking', 'passenger'),
    ).rejects.toThrow('ne peut plus être annulée');
    expect(f.manager.save).toHaveBeenCalledTimes(1);
  });
});
