import { Repository } from 'typeorm';
import { Trip, TripStatus } from './entities/trip.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import {
  assertTripDetailsEditable,
  assertTripPublicationWithdrawable,
  hasUnfinishedTripPickup,
} from './trip-lifecycle.policy';
import { withdrawTripPublication } from './trip-publication.repository';
import { pauseTripBeforePickup } from './pause-trip.repository';
import { TripsService } from './trips.service';

const terminal = [
  TripStatus.CANCELLED,
  TripStatus.COMPLETED,
  TripStatus.EXPIRED,
];
function fixture() {
  const trip = {
    id: 'trip',
    driverId: 'driver',
    status: TripStatus.PENDING,
    startedAt: null,
    tripRequestId: null,
  } as Trip;
  const rows: Booking[] = [];
  const query = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getMany: jest.fn(async () => rows),
  };
  const trips = {
    findOne: jest.fn(async () => trip),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const manager = {
    query: jest.fn().mockResolvedValue([{ blocked: false }]),
    getRepository: (entity) =>
      entity === Trip ? trips : { createQueryBuilder: () => query },
  };
  const transaction = jest.fn(async (_isolation, work) => work(manager));
  const repository = {
    manager: { transaction },
  } as unknown as Repository<Trip>;
  const service: TripsService = Object.assign(
    Object.create(TripsService.prototype),
    {
      tripRepository: { ...trips, manager: { transaction } },
      logger: { log: jest.fn(), warn: jest.fn() },
      cacheService: { del: jest.fn() },
      logTripStateChange: jest.fn(),
      notifyPassengersAboutTripPause: jest.fn(),
      findOne: jest.fn(async () => trip),
      getTripUpdateSnapshot: jest.fn().mockReturnValue({}),
      startTrip: jest.fn().mockResolvedValue({ command: 'start' }),
      pauseTrip: jest.fn().mockResolvedValue({ command: 'pause' }),
      completeTrip: jest.fn().mockResolvedValue({ command: 'complete' }),
      cancelTripAfterDriverAbandonment: jest
        .fn()
        .mockResolvedValue({ command: 'cancel' }),
    },
  );
  return {
    trip,
    rows,
    trips,
    manager,
    transaction,
    repository,
    query,
    service,
  };
}

describe('trip lifecycle security boundaries N4/N14', () => {
  it.each(terminal)('rejects edits and withdrawal for %s', (status) => {
    const f = fixture();
    f.trip.status = status;
    expect(() => assertTripDetailsEditable(f.trip)).toThrow();
    expect(() => assertTripPublicationWithdrawable(f.trip)).toThrow();
  });
  it.each([
    { startedAt: new Date() },
    { tripRequestId: 'request' },
    { status: TripStatus.ACTIVE },
  ])(
    'does not withdraw paused, linked or active trips: %p',
    async (override) => {
      const f = fixture();
      Object.assign(f.trip, override);
      await expect(
        withdrawTripPublication(f.repository, 'trip', 'driver'),
      ).rejects.toMatchObject({ status: 400 });
      expect(f.trips.update).not.toHaveBeenCalled();
    },
  );
  it('withdraws only through a locked narrow status update', async () => {
    const f = fixture();
    await withdrawTripPublication(f.repository, 'trip', 'driver');
    expect(f.transaction).toHaveBeenCalledWith(
      'READ COMMITTED',
      expect.any(Function),
    );
    expect(f.manager.query.mock.calls.slice(0, 2).map((c) => c[0])).toEqual([
      "SET LOCAL lock_timeout = '3s'",
      "SET LOCAL statement_timeout = '10s'",
    ]);
    expect(f.manager.query.mock.calls[2][1]).toEqual([
      'trip-booking-creation:trip',
    ]);
    expect(f.trips.findOne).toHaveBeenCalledWith({
      where: { id: 'trip', driverId: 'driver' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(f.trips.findOne.mock.invocationCallOrder[0]).toBeLessThan(
      f.manager.query.mock.invocationCallOrder[3],
    );
    expect(f.trips.update).toHaveBeenCalledWith(
      { id: 'trip', driverId: 'driver' },
      { status: TripStatus.CANCELLED },
    );
  });
  it.each([{ rows: [{ blocked: true }] }, { rows: [] }])(
    'fails closed on protected bookings or missing evidence (%p)',
    async ({ rows }) => {
      const f = fixture();
      f.manager.query.mockResolvedValue(rows);
      await expect(
        withdrawTripPublication(f.repository, 'trip', 'driver'),
      ).rejects.toMatchObject({
        response: { code: 'TRIP_WITHDRAWAL_HAS_BOOKINGS' },
      });
      expect(f.trips.update).not.toHaveBeenCalled();
    },
  );
  it('conceals a missing or foreign-owned trip', async () => {
    const f = fixture();
    f.trips.findOne.mockResolvedValue(null as never);
    await expect(
      withdrawTripPublication(f.repository, 'trip', 'stranger'),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.trips.update).not.toHaveBeenCalled();
  });
  it.each([
    'pickedUp',
    'pickedUpConfirmedByPassenger',
    'pickedUpAt',
    'pickedUpConfirmedAt',
  ])('honors pickup evidence %s', (field) => {
    expect(
      hasUnfinishedTripPickup(Object.assign(new Booking(), {
        status: BookingStatus.ACCEPTED,
        [field]: field.endsWith('At') ? new Date() : true,
      })),
    ).toBe(true);
  });
  it('treats uncertain boarding as protected and a completed dropoff as finished', () => {
    expect(
      hasUnfinishedTripPickup({
        status: BookingStatus.BOARDING_UNCERTAIN,
      } as Booking),
    ).toBe(true);
    expect(
      hasUnfinishedTripPickup({
        status: BookingStatus.COMPLETED,
        pickedUp: true,
      } as Booking),
    ).toBe(false);
  });
  it.each([...terminal, TripStatus.PENDING])(
    'pause cannot reopen %s',
    async (status) => {
      const f = fixture();
      f.trip.status = status;
      await expect(
        pauseTripBeforePickup(f.repository, 'trip', 'driver'),
      ).rejects.toMatchObject({ status: 400 });
      expect(f.trips.update).not.toHaveBeenCalled();
    },
  );
  it.each([
    { pickedUpAt: new Date() },
    { status: BookingStatus.BOARDING_UNCERTAIN },
  ])('pause checks locked boarding records %p', async (override) => {
    const f = fixture();
    f.trip.status = TripStatus.ACTIVE;
    f.rows.push({ status: BookingStatus.ACCEPTED, ...override } as Booking);
    await expect(
      pauseTripBeforePickup(f.repository, 'trip', 'driver'),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.query.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(f.trips.update).not.toHaveBeenCalled();
  });
  it('pause retains startedAt and returns only accepted notification recipients', async () => {
    const f = fixture();
    f.trip.status = TripStatus.ACTIVE;
    const startedAt = new Date('2026-01-01T00:00:00Z');
    f.trip.startedAt = startedAt;
    f.rows.push(
      { id: 'accepted', status: BookingStatus.ACCEPTED } as Booking,
      { id: 'past', status: BookingStatus.COMPLETED } as Booking,
    );
    const result = await pauseTripBeforePickup(f.repository, 'trip', 'driver');
    expect(result.acceptedBookings.map((b) => b.id)).toEqual(['accepted']);
    expect(result.trip.startedAt).toEqual(startedAt);
    expect(f.trips.update).toHaveBeenCalledWith(
      { id: 'trip', driverId: 'driver' },
      { status: TripStatus.PENDING, ongoingExpiryAnchorAt: expect.any(Date) },
    );
  });
  it.each(
    terminal.flatMap((current) =>
      [undefined, TripStatus.PENDING, TripStatus.ACTIVE, current].map(
        (next) => [current, next],
      ),
    ),
  )('PUT cannot edit terminal %s via status %s', async (current, next) => {
    const f = fixture();
    f.trip.status = current!;
    await expect(
      f.service.update('trip', 'driver', { status: next }),
    ).rejects.toMatchObject({ response: { code: 'TRIP_NOT_EDITABLE' } });
    expect(f.service.startTrip).not.toHaveBeenCalled();
    expect(f.service.pauseTrip).not.toHaveBeenCalled();
    expect(f.service.completeTrip).not.toHaveBeenCalled();
    expect(f.trips.update).not.toHaveBeenCalled();
  });
  it.each([
    [TripStatus.PENDING, TripStatus.ACTIVE, 'start'],
    [TripStatus.ACTIVE, TripStatus.PENDING, 'pause'],
    [TripStatus.ACTIVE, TripStatus.COMPLETED, 'complete'],
    [TripStatus.PENDING, TripStatus.CANCELLED, 'cancel'],
  ])(
    'legacy %s -> %s uses guarded %s command',
    async (current, next, command) => {
      const f = fixture();
      f.trip.status = current as TripStatus;
      await expect(
        f.service.update('trip', 'driver', { status: next as TripStatus }),
      ).resolves.toEqual({ command });
      expect(f.trips.update).not.toHaveBeenCalled();
    },
  );
  it.each([null, 'invalid', TripStatus.EXPIRED])(
    'rejects invalid or system-only status %s',
    async (status) => {
      const f = fixture();
      await expect(
        f.service.update('trip', 'driver', { status: status as TripStatus }),
      ).rejects.toMatchObject({ status: 400 });
    },
  );
  it('does not invalidate caches before a failed withdrawal commits', async () => {
    const f = fixture();
    f.trips.update.mockRejectedValue(new Error('rollback'));
    await expect(f.service.remove('trip', 'driver')).rejects.toThrow(
      'rollback',
    );
    expect((f.service as any).cacheService.del).not.toHaveBeenCalled();
  });

  it('notifies only accepted passengers and only after the pause transaction resolves', async () => {
    const f = fixture();
    f.trip.status = TripStatus.ACTIVE;
    f.rows.push(
      { id: 'accepted', status: BookingStatus.ACCEPTED } as Booking,
      { id: 'old', status: BookingStatus.COMPLETED } as Booking,
    );
    let release!: () => void;
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.trips.update.mockImplementation(async () => {
      entered();
      await releasePromise;
      return { affected: 1 };
    });
    const work = TripsService.prototype.pauseTrip.call(
      f.service,
      'trip',
      'driver',
    );
    await enteredPromise;
    expect(
      (f.service as any).notifyPassengersAboutTripPause,
    ).not.toHaveBeenCalled();
    expect((f.service as any).cacheService.del).not.toHaveBeenCalled();
    release();
    await work;
    expect(
      (f.service as any).notifyPassengersAboutTripPause,
    ).toHaveBeenCalledTimes(1);
    expect(
      (f.service as any).notifyPassengersAboutTripPause,
    ).toHaveBeenCalledWith(f.trip, [f.rows[0]]);
  });

  it('does not notify passengers about a pause that failed in SQL', async () => {
    const f = fixture();
    f.trip.status = TripStatus.ACTIVE;
    f.trips.update.mockRejectedValue(new Error('rollback'));
    await expect(
      TripsService.prototype.pauseTrip.call(f.service, 'trip', 'driver'),
    ).rejects.toThrow('rollback');
    expect(
      (f.service as any).notifyPassengersAboutTripPause,
    ).not.toHaveBeenCalled();
    expect((f.service as any).cacheService.del).not.toHaveBeenCalled();
  });
});
