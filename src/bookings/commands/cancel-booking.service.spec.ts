import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CancelBookingService } from './cancel-booking.service';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { BookingsService } from '../bookings.service';
import { BookingsModule } from '../bookings.module';
import { BookingCancellationRepository } from '../repositories/booking-cancellation.repository';
import { TypeOrmBookingCancellationRepository } from '../repositories/typeorm-booking-cancellation.repository';

function fixture() {
  const trip = {
    id: 'trip',
    driverId: 'driver',
    driver: { id: 'driver' },
  } as Trip;
  const context = {
    id: 'booking',
    tripId: trip.id,
    passengerId: 'passenger',
    passenger: { id: 'passenger' },
    status: BookingStatus.ACCEPTED,
    trip,
  } as Booking;
  const committed = {
    booking: {
      ...context,
      status: BookingStatus.CANCELLED,
      cancelledAt: new Date(),
    },
    trip: { ...trip },
    oldStatus: BookingStatus.ACCEPTED,
  };
  const repository = {
    findContext: jest.fn().mockResolvedValue(context),
    cancelBeforePickup: jest.fn().mockResolvedValue(committed),
  };
  return {
    context,
    committed,
    repository,
    service: new CancelBookingService(repository),
  };
}

describe('cancel booking use case', () => {
  it('resolves the module command and repository providers through Nest without I/O', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const binding = providers.find(
      (p) => p.provide === BookingCancellationRepository,
    );
    expect(binding).toEqual({
      provide: BookingCancellationRepository,
      useClass: TypeOrmBookingCancellationRepository,
    });
    expect(providers).toContain(CancelBookingService);
    const module = await Test.createTestingModule({
      providers: [
        CancelBookingService,
        binding,
        { provide: getRepositoryToken(Booking), useValue: {} },
      ],
    }).compile();
    try {
      expect(module.get(CancelBookingService)).toBeInstanceOf(
        CancelBookingService,
      );
      expect(module.get(BookingCancellationRepository)).toBeInstanceOf(
        TypeOrmBookingCancellationRepository,
      );
    } finally {
      await module.close();
    }
  });

  it.each([
    ['', 'passenger'],
    ['booking', ''],
  ])('fails closed for missing identity (%s, %s)', async (id, user) => {
    const f = fixture();
    await expect(f.service.execute(id, user)).rejects.toThrow(
      NotFoundException,
    );
    expect(f.repository.findContext).not.toHaveBeenCalled();
    expect(f.repository.cancelBeforePickup).not.toHaveBeenCalled();
  });

  it.each(['booking', 'trip', 'outsider'])(
    'does not write with an inaccessible %s',
    async (reason) => {
      const f = fixture();
      if (reason === 'booking')
        f.repository.findContext.mockResolvedValue(null);
      if (reason === 'trip') f.context.trip = null as any;
      await expect(
        f.service.execute(
          'booking',
          reason === 'outsider' ? 'outsider' : 'passenger',
        ),
      ).rejects.toThrow(
        reason === 'outsider' ? ForbiddenException : NotFoundException,
      );
      expect(f.repository.cancelBeforePickup).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      user: 'driver',
      patch: { trip: { driverId: 'driver', tripRequestId: 'request' } },
      message: 'commande de trajet',
    },
    {
      user: 'driver',
      patch: { status: BookingStatus.PENDING },
      message: 'uniquement une réservation acceptée',
    },
    { user: 'driver', patch: { pickedUp: true }, message: 'déjà embarqué' },
    {
      user: 'driver',
      patch: { pickedUpConfirmedByPassenger: true },
      message: 'déjà embarqué',
    },
    ...[
      BookingStatus.COMPLETED,
      BookingStatus.NO_SHOW,
      BookingStatus.BOARDING_UNCERTAIN,
    ].map((status) => ({
      user: 'passenger',
      patch: { status },
      message: 'déjà terminée',
    })),
  ])(
    'preserves the preflight error for $user / $message',
    async ({ user, patch, message }) => {
      const f = fixture();
      Object.assign(f.context, patch);
      await expect(f.service.execute('booking', user)).rejects.toThrow(message);
      expect(f.repository.cancelBeforePickup).not.toHaveBeenCalled();
    },
  );

  it.each(['driver', 'passenger'])(
    'returns committed state, with notification relations, for %s',
    async (user) => {
      const f = fixture();
      const result = await f.service.execute('booking', user);
      expect(f.repository.cancelBeforePickup).toHaveBeenCalledWith(
        'booking',
        user,
      );
      expect(result).toBe(f.committed);
      expect(result.booking.status).toBe(BookingStatus.CANCELLED);
      expect(result.booking.cancelledAt).toBeInstanceOf(Date);
      expect(result.booking.passenger).toBe(f.context.passenger);
      expect(result.booking.trip).toBe(result.trip);
      expect(result.trip.driver).toBe(f.context.trip.driver);
      expect(f.context.status).toBe(BookingStatus.ACCEPTED);
    },
  );

  it('propagates a rejection under locks despite a valid preflight read', async () => {
    const f = fixture();
    const error = new Error('concurrent pickup');
    f.repository.cancelBeforePickup.mockRejectedValue(error);
    await expect(f.service.execute('booking', 'passenger')).rejects.toBe(error);
  });
});

describe('cancellation facade post-commit boundary', () => {
  function facade(execute: jest.Mock) {
    return Object.assign(Object.create(BookingsService.prototype), {
      cancellations: { execute },
      logger: { log: jest.fn() },
      refundPointsPaymentIfNeeded: jest.fn(),
      recalculateAvailableSeatsForTrip: jest.fn(),
      notifyPassengerOfStatusChange: jest.fn(),
      cacheService: { del: jest.fn() },
    });
  }

  it('waits for commit before refunds, seat recalculation, notifications and cache invalidation', async () => {
    const f = fixture();
    let commit!: (value: typeof f.committed) => void;
    const pending = new Promise<typeof f.committed>((resolve) => {
      commit = resolve;
    });
    const execute = jest.fn().mockReturnValue(pending);
    const service = facade(execute);
    const work = service.cancel('booking', 'driver');
    await Promise.resolve();
    expect(service.refundPointsPaymentIfNeeded).not.toHaveBeenCalled();
    expect(service.recalculateAvailableSeatsForTrip).not.toHaveBeenCalled();
    expect(service.notifyPassengerOfStatusChange).not.toHaveBeenCalled();
    expect(service.cacheService.del).not.toHaveBeenCalled();
    commit(f.committed);
    await work;
    expect(execute).toHaveBeenCalledWith('booking', 'driver');
    expect(service.refundPointsPaymentIfNeeded).toHaveBeenCalledWith(
      f.committed.booking,
    );
    expect(service.recalculateAvailableSeatsForTrip).toHaveBeenCalledWith(
      'trip',
    );
    expect(service.notifyPassengerOfStatusChange).toHaveBeenCalledWith(
      f.committed.booking,
      BookingStatus.CANCELLED,
    );
    expect(service.cacheService.del).toHaveBeenCalledTimes(4);
  });

  it('does not execute any post-commit effect when cancellation fails', async () => {
    const service = facade(
      jest.fn().mockRejectedValue(new Error('commit failed')),
    );
    await expect(service.cancel('booking', 'driver')).rejects.toThrow(
      'commit failed',
    );
    expect(service.refundPointsPaymentIfNeeded).not.toHaveBeenCalled();
    expect(service.recalculateAvailableSeatsForTrip).not.toHaveBeenCalled();
    expect(service.notifyPassengerOfStatusChange).not.toHaveBeenCalled();
    expect(service.cacheService.del).not.toHaveBeenCalled();
  });
});
