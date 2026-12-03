import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { BookingsModule } from '../bookings.module';
import { RideAwarenessRepository } from './ride-awareness.repository';
import { TypeOrmRideAwarenessRepository } from './typeorm-ride-awareness.repository';
import { RideNotificationRepository } from './ride-notification.repository';
import { TypeOrmRideNotificationRepository } from './typeorm-ride-notification.repository';
import { RideAwarenessService } from '../progression/ride-awareness.service';
import { AutomaticRideEffectsService } from '../progression/automatic-ride-effects.service';
import { RideProgressNotificationsService } from '../notifications/ride-progress-notifications.service';
import { CacheService } from '../../common/services/cache.service';
import { WalletService } from '../../wallet/wallet.service';
import { DriverSettlementsService } from '../../driver-settlements/driver-settlements.service';
import { NotificationService } from '../../notifications/notifications.service';
import { AutomaticBoardingRepository } from './automatic-boarding.repository';
import { TypeOrmAutomaticBoardingRepository } from './typeorm-automatic-boarding.repository';
import { AutomaticTripCompletionRepository } from './automatic-trip-completion.repository';
import { TypeOrmAutomaticTripCompletionRepository } from './typeorm-automatic-trip-completion.repository';
import { AutomaticBoardingService } from '../progression/automatic-boarding.service';
import { AutomaticBoardingAbsenceService } from '../progression/automatic-boarding-absence.service';
import { AutomaticTripCompletionService } from '../progression/automatic-trip-completion.service';
import { LocationHistoryService } from '../../common/services/location-history.service';

describe('automatic progression repository bindings', () => {
  it('resolves real Nest bindings for progression, awareness and effects without the facade', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const ports = [
      AutomaticBoardingRepository,
      AutomaticTripCompletionRepository,
      RideAwarenessRepository,
      RideNotificationRepository,
    ];
    const bindings = ports.map((port) =>
      providers.find((provider) => provider.provide === port),
    );
    expect(bindings).toEqual([
      {
        provide: AutomaticBoardingRepository,
        useClass: TypeOrmAutomaticBoardingRepository,
      },
      {
        provide: AutomaticTripCompletionRepository,
        useClass: TypeOrmAutomaticTripCompletionRepository,
      },
      { provide: RideAwarenessRepository, useClass: TypeOrmRideAwarenessRepository },
      { provide: RideNotificationRepository, useClass: TypeOrmRideNotificationRepository },
    ]);
    const services = [
      AutomaticBoardingService,
      AutomaticBoardingAbsenceService,
      AutomaticTripCompletionService,
      RideAwarenessService,
      AutomaticRideEffectsService,
      RideProgressNotificationsService,
    ];
    expect(providers).toEqual(expect.arrayContaining(services));
    const module = await Test.createTestingModule({
      providers: [
        ...bindings,
        ...services,
        ...[Booking, Trip, User].map((entity) => ({
          provide: getRepositoryToken(entity),
          useValue: {},
        })),
        { provide: LocationHistoryService, useValue: {} },
        ...[CacheService, WalletService, DriverSettlementsService, NotificationService].map(provide => ({ provide, useValue: {} })),
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();
    try {
      for (const service of services)
        expect(module.get(service)).toBeInstanceOf(service);
    } finally {
      await module.close();
    }
  });

  it('retains current KYC checks and a conditional driver-arrival timestamp', async () => {
    const users = {
      findOne: jest
        .fn()
        .mockResolvedValue({ kycDocuments: [{ status: 'approved' }] }),
    };
    const bookings = { update: jest.fn().mockResolvedValue({ affected: 1 }) };
    const repository = new TypeOrmAutomaticBoardingRepository(
      bookings as any,
      users as any,
    );
    expect(await repository.hasApprovedPassengerKyc('passenger')).toBe(true);
    expect(users.findOne).toHaveBeenCalledWith({
      where: { id: 'passenger' },
      relations: ['kycDocuments'],
    });
    users.findOne.mockResolvedValue(null);
    expect(await repository.hasApprovedPassengerKyc('missing')).toBe(false);
    const now = new Date();
    await repository.markDriverArrived('booking', now);
    expect(bookings.update.mock.calls[0][0]).toMatchObject({
      id: 'booking',
      status: BookingStatus.ACCEPTED,
      driverPickupArrivedAt: expect.objectContaining({ _type: 'isNull' }),
    });
  });

  it.each([0, 1, undefined])(
    'returns success only for one changed trip and preserves the subscriber identity (affected=%s)',
    async (affected) => {
      const trips = { update: jest.fn().mockResolvedValue({ affected }) };
      const repository = new TypeOrmAutomaticTripCompletionRepository(
        {} as any,
        trips as any,
      );
      const patch = { completedAt: new Date() };
      expect(await repository.completePublishedTrip('trip', patch)).toBe(
        affected === 1,
      );
      expect(trips.update).toHaveBeenCalledWith(
        { id: 'trip', status: TripStatus.ACTIVE },
        { id: 'trip', status: TripStatus.COMPLETED, ...patch },
      );
    },
  );
});
