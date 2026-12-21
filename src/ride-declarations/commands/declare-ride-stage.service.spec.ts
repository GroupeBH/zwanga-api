import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { BookingsModule } from '../../bookings/bookings.module';
import { BookingsService } from '../../bookings/bookings.service';
import { ArrivalAssistanceService } from '../../bookings/arrival-assistance.service';
import { Booking, BookingStatus } from '../../bookings/entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { DeclareRideStageService } from './declare-ride-stage.service';
import { RideDeclarationReadsService } from '../queries/ride-declaration-reads.service';
import { RideDeclarationsService } from '../ride-declarations.service';
import { RideEffectsService } from '../ride-effects.service';
import {
  RideDeclarationRepository,
  RideDeclarationTransaction,
} from '../repositories/ride-declaration.repository';
import { RideEffectsRepository } from '../repositories/ride-effects.repository';
import { TypeOrmRideDeclarationRepository } from '../repositories/typeorm-ride-declaration.repository';
import { TypeOrmRideEffectsRepository } from '../repositories/typeorm-ride-effects.repository';
import { RideDeclarationDto } from '../ride-declaration.dto';

function fixture() {
  const order: string[] = [];
  const trip = {
    id: 'trip',
    driverId: 'driver',
    tripRequestId: 'request',
    status: TripStatus.ACTIVE,
  } as Trip;
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
  } as Booking;
  const tx = {
    trip,
    booking,
    hasApprovedPassengerKyc: jest.fn().mockResolvedValue(true),
    persist: jest.fn(async () => {
      order.push('persist');
    }),
  };
  const repository = {
    findIdentity: jest.fn().mockResolvedValue({
      id: booking.id,
      tripId: trip.id,
      passengerId: 'passenger',
    }),
    withLockedBooking: jest.fn(
      async (
        _id,
        _tripId,
        work: (tx: RideDeclarationTransaction) => Promise<unknown>,
      ) => {
        order.push('lock');
        const result = await work(tx);
        order.push('commit');
        return result;
      },
    ),
  };
  const assistance = {
    latestObservation: jest.fn(async () => {
      order.push('observation');
      return undefined;
    }),
  };
  const command = new DeclareRideStageService(
    repository as unknown as RideDeclarationRepository,
    assistance as any,
  );
  const bookings = {
    invalidateManualRideCaches: jest.fn(async () => {
      order.push('cache');
    }),
  };
  const confirmed = jest.fn();
  const facade = new RideDeclarationsService(
    command,
    {} as any,
    {} as any,
    bookings as any,
    { confirmed } as any,
  );
  const dto: RideDeclarationDto = {
    eventId: 'event',
    actorUserId: 'driver',
    stage: 'pickup',
    decision: 'confirm',
    occurredAt: new Date().toISOString(),
  };
  return {
    order,
    trip,
    booking,
    tx,
    repository,
    assistance,
    command,
    facade,
    bookings,
    dto, confirmed,
  };
}

describe('ride use case boundaries', () => {
  it('guest ride on a published trip: only the driver confirms both stages', async () => {
    const h = fixture();
    h.trip.tripRequestId = null;
    h.booking.isGuestRide = true;
    await expect(h.facade.declare('booking', 'passenger', { ...h.dto, actorUserId: 'passenger' })).rejects.toThrow(/invité/);
    expect(h.tx.persist).not.toHaveBeenCalled();
    const pickup = await h.facade.declare('booking', 'driver', h.dto);
    expect(pickup).toMatchObject({ confirmationMode: 'driver_only', pickup: { status: 'confirmed' } });
    const dropoff = await h.facade.declare('booking', 'driver', { ...h.dto, stage: 'dropoff', eventId: 'arrival' });
    expect(dropoff.dropoff.status).toBe('confirmed');
    expect(h.booking.droppedOffConfirmedByPassenger).not.toBe(true);
    expect(h.confirmed.mock.calls).toEqual([['trip', 'booking', 'pickup'], ['trip', 'booking', 'dropoff']]);
  });
  it('wires the actual module registrations without exposing persistence through HTTP', async () => {
    const wanted = [
      DeclareRideStageService,
      RideDeclarationReadsService,
      RideEffectsService,
      RideDeclarationsService,
      RideDeclarationRepository,
      RideEffectsRepository,
    ];
    const providers = Reflect.getMetadata('providers', BookingsModule).filter(
      (provider) => wanted.includes(provider.provide ?? provider),
    );
    expect(providers).toHaveLength(wanted.length);
    const module = await Test.createTestingModule({
      providers: [
        ...providers,
        { provide: DataSource, useValue: {} },
        { provide: BookingsService, useValue: {} },
        { provide: ArrivalAssistanceService, useValue: {} },
      ],
    }).compile();
    try {
      expect(module.get(RideDeclarationsService)).toBeInstanceOf(
        RideDeclarationsService,
      );
      expect(module.get(RideDeclarationRepository)).toBeInstanceOf(
        TypeOrmRideDeclarationRepository,
      );
      expect(module.get(RideEffectsRepository)).toBeInstanceOf(
        TypeOrmRideEffectsRepository,
      );
    } finally {
      await module.close();
    }
  });
  it('invalidates caches only after the SQL transaction committed', async () => {
    const h = fixture();
    await h.facade.declare('booking', 'driver', h.dto);
    expect(h.order).toEqual(['lock', 'persist', 'commit', 'cache']);
  });
  it('propagates a failed write without invalidating caches or pretending confirmation succeeded', async () => {
    const h = fixture(),
      error = new Error('synthetic rollback');
    h.tx.persist.mockRejectedValueOnce(error);
    await expect(h.facade.declare('booking', 'driver', h.dto)).rejects.toBe(
      error,
    );
    expect(h.bookings.invalidateManualRideCaches).not.toHaveBeenCalled();
    expect(h.order).not.toContain('commit');
  });
  it('does not undo a committed ride when cache invalidation is unavailable', async () => {
    const h = fixture();
    h.bookings.invalidateManualRideCaches.mockRejectedValueOnce(
      new Error('synthetic cache outage'),
    );
    expect(
      (await h.facade.declare('booking', 'driver', h.dto)).pickup.status,
    ).toBe('confirmed');
    expect(h.tx.persist).toHaveBeenCalledTimes(1);
  });
  it('reads Redis observations before locking and rechecks live persisted GPS before consent', async () => {
    const h = fixture();
    h.booking.pickedUp = true;
    h.booking.arrivalPrompt = {
      id: 'prompt',
      proposedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    };
    await expect(
      h.command.execute('booking', 'passenger', {
        ...h.dto,
        actorUserId: 'passenger',
        stage: 'dropoff',
        arrivalPromptId: 'prompt',
      }),
    ).rejects.toMatchObject({
      response: { code: 'RIDE_ARRIVAL_PROMPT_UNAVAILABLE' },
    });
    expect(h.order).toEqual(['observation', 'lock']);
    expect(h.tx.persist).not.toHaveBeenCalled();
  });
  it('does not consult GPS or KYC when a changed account already invalidates the request', async () => {
    const h = fixture();
    await expect(
      h.command.execute('booking', 'passenger', h.dto),
    ).rejects.toMatchObject({ response: { code: 'RIDE_ACCOUNT_CHANGED' } });
    expect(h.repository.findIdentity).not.toHaveBeenCalled();
    expect(h.assistance.latestObservation).not.toHaveBeenCalled();
  });
  it('checks KYC against the locked trip, not an earlier reference snapshot', async () => {
    const h = fixture();
    h.trip.requiresPassengerKyc = true;
    h.tx.hasApprovedPassengerKyc.mockResolvedValueOnce(false);
    await expect(
      h.command.execute('booking', 'driver', h.dto),
    ).rejects.toMatchObject({
      response: { code: 'PASSENGER_KYC_REQUIRED', action: 'complete_kyc' },
    });
    expect(h.tx.persist).not.toHaveBeenCalled();
    expect(h.order).toEqual(['lock']);
  });
});
