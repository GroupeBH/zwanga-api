import { Logger } from '@nestjs/common';
import { TypeOrmBookingCreationRepository } from './typeorm-booking-creation.repository';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';

function fixture() {
  const steps: string[] = [];
  const trip = {
    id: 'trip',
    driverId: 'driver',
    totalSeats: 4,
    availableSeats: 4,
    status: TripStatus.PENDING,
  } as Trip;
  const booking = {
    passengerId: 'passenger',
    tripId: trip.id,
    numberOfSeats: 1,
    firstTripSubsidyApplied: true,
    grossPaymentAmount: 5000,
    paymentAmount: 2000,
    zwangaSubsidyAmount: 3000,
  } as Booking;
  const aggregate = {
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawOne: jest.fn().mockResolvedValue({ seats: '2' }),
  };
  const users = {
    findOne: jest
      .fn()
      .mockResolvedValue({ kycDocuments: [{ status: KycStatus.APPROVED }] }),
  };
  const savepoint = { save: jest.fn(async (b) => ({ ...b, id: 'saved' })) };
  const manager = {
    query: jest.fn(async () => {
      steps.push('advisory-lock');
    }),
    findOne: jest.fn(async (entity, options) => {
      steps.push(
        entity === User
          ? `account:${options.where.id}`
          : entity === Trip
            ? 'trip-lock'
            : 'duplicate-check',
      );
      return entity === Trip
        ? trip
        : entity === User
          ? { isActive: true, status: 'active' }
          : null;
    }),
    getRepository: jest.fn((entity) =>
      entity === User ? users : { createQueryBuilder: () => aggregate },
    ),
    update: jest.fn(),
    save: jest.fn(async (b) => ({ ...b, id: 'saved' })),
    transaction: jest.fn(async (work) => {
      steps.push('savepoint');
      return work(savepoint);
    }),
  };
  const trips = {
    findOne: jest.fn().mockResolvedValue(trip),
    manager: {
      transaction: jest.fn(async (work) => {
        steps.push('begin');
        const result = await work(manager);
        steps.push('commit');
        return result;
      }),
    },
  };
  const bookings = {
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((value) => value),
    count: jest.fn().mockResolvedValue(0),
  };
  const repository = new TypeOrmBookingCreationRepository(
    bookings as any,
    trips as any,
    users as any,
  );
  const hooks = {
    lockRequest: jest.fn(async () => {
      steps.push('request-lock');
    }),
    validate: jest.fn(async () => {
      steps.push('selection-validation');
    }),
    selected: jest.fn(async () => {
      steps.push('selected');
    }),
  };
  return {
    steps,
    trip,
    booking,
    manager,
    trips,
    users,
    bookings,
    repository,
    hooks,
    savepoint,
    aggregate,
  };
}

describe('booking creation repository', () => {
  beforeAll(() => Logger.overrideLogger(false));
  it('keeps shared-selection state scoped and all hooks/writes on the same transaction', async () => {
    const f = fixture(),
      scoped = f.repository.forSelection(f.hooks);
    expect(scoped.preAccepted).toBe(true);
    expect(f.repository.preAccepted).toBe(false);
    await scoped.withBookableTrip(f.trip, 'passenger', 1, async (tx) => {
      expect(tx.trip).toBe(f.trip);
      expect(await tx.hasActiveBooking()).toBe(false);
      expect(await tx.hasApprovedPassengerKyc()).toBe(true);
      expect(await tx.acceptedSeatCount()).toBe(2);
      await tx.validateSelection();
      await tx.setAvailableSeats(1);
      const booking = await tx.saveBooking(f.booking);
      await tx.selected(booking);
      return booking;
    });
    expect(f.steps).toEqual([
      'begin',
      'account:driver',
      'account:passenger',
      'request-lock',
      'advisory-lock',
      'trip-lock',
      'duplicate-check',
      'selection-validation',
      'savepoint',
      'selected',
      'commit',
    ]);
    expect(f.hooks.lockRequest).toHaveBeenCalledWith(f.manager);
    expect(f.hooks.validate).toHaveBeenCalledWith(f.manager, f.trip);
    expect(f.hooks.selected).toHaveBeenCalledWith(
      f.manager,
      expect.objectContaining({ id: 'saved' }),
    );
    expect(f.manager.update).toHaveBeenCalledWith(Trip, 'trip', {
      availableSeats: 1,
    });
    expect(f.aggregate.where).toHaveBeenCalledWith('booking.tripId = :tripId', {
      tripId: 'trip',
    });
    expect(f.aggregate.andWhere).toHaveBeenCalledWith(
      'booking.status = :status',
      { status: BookingStatus.ACCEPTED },
    );
    expect(f.trips.manager.transaction).toHaveBeenCalledTimes(1);
    expect(f.manager.getRepository).toHaveBeenCalledWith(User);
  });
  it('rolls back only the failed subsidy savepoint and retries the normal fare', async () => {
    const f = fixture();
    f.savepoint.save.mockRejectedValue({ code: '23505' });
    const booking = await f.repository.withBookableTrip(
      f.trip,
      'passenger',
      1,
      (tx) => tx.saveBooking(f.booking),
    );
    expect(booking).toMatchObject({
      firstTripSubsidyApplied: false,
      grossPaymentAmount: 5000,
      paymentAmount: 5000,
      zwangaSubsidyAmount: 0,
    });
    expect(f.manager.save).toHaveBeenCalledTimes(1);
    expect(f.savepoint.save).toHaveBeenCalledTimes(1);
  });
  it.each(['connection', 'no-subsidy'])(
    'propagates %s failures without retrying business writes',
    async (type) => {
      const f = fixture(),
        error = { code: type === 'connection' ? '08006' : '23505' };
      if (type === 'no-subsidy') {
        f.booking.firstTripSubsidyApplied = false;
        f.manager.save.mockRejectedValue(error);
      } else f.savepoint.save.mockRejectedValue(error);
      await expect(
        f.repository.withBookableTrip(f.trip, 'passenger', 1, (tx) =>
          tx.saveBooking(f.booking),
        ),
      ).rejects.toEqual(error);
      expect(f.steps).not.toContain('commit');
      expect(f.manager.save).toHaveBeenCalledTimes(
        type === 'no-subsidy' ? 1 : 0,
      );
    },
  );
  it('does not write or select after account suspension', async () => {
    const f = fixture();
    f.manager.findOne.mockResolvedValue({
      isActive: false,
      status: 'suspended',
    } as any);
    const work = jest.fn();
    await expect(
      f.repository
        .forSelection(f.hooks)
        .withBookableTrip(f.trip, 'passenger', 1, work),
    ).rejects.toMatchObject({ response: { code: 'ACCOUNT_UNAVAILABLE' } });
    expect(work).not.toHaveBeenCalled();
    expect(f.hooks.lockRequest).not.toHaveBeenCalled();
  });
  it('propagates failure in the selection hook to the parent transaction', async () => {
    const f = fixture();
    f.hooks.selected.mockRejectedValue(Error('selection failed'));
    await expect(
      f.repository
        .forSelection(f.hooks)
        .withBookableTrip(f.trip, 'passenger', 1, async (tx) => {
          const booking = await tx.saveBooking(f.booking);
          await tx.selected(booking);
          return booking;
        }),
    ).rejects.toThrow('selection failed');
    expect(f.steps).not.toContain('commit');
  });
  it('retains passenger and active-status restrictions in preflight reads', async () => {
    const f = fixture();
    await f.repository.findTrip('trip');
    await f.repository.findActiveBooking('trip', 'passenger');
    expect(f.trips.findOne).toHaveBeenCalledWith({
      where: { id: 'trip' },
      relations: ['bookings', 'driver'],
    });
    expect(f.bookings.findOne).toHaveBeenCalledWith({
      where: {
        tripId: 'trip',
        passengerId: 'passenger',
        status: expect.objectContaining({
          _type: 'in',
          _value: ['pending', 'accepted'],
        }),
      },
    });
    await f.repository.hasCompletedRide(f.booking);
    await f.repository.hasOtherSubsidyReservation(f.booking);
    expect(f.bookings.count.mock.calls[0][0].where).toHaveLength(4);
    expect(f.bookings.count.mock.calls[1][0].where).toMatchObject({
      passengerId: 'passenger',
      firstTripSubsidyApplied: true,
    });
  });
});
