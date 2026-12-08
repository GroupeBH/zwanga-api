import { MODULE_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import * as detection from '../boarding-detection';
import { BookingsModule } from '../bookings.module';
import { typeOrmEntities } from '../../database/entities';
import { databaseMigrations } from '../../database/migrations';
import { BookingWaitingAndStops1780000154000 } from '../../database/migrations/1780000154000-BookingWaitingAndStops';
import { AutomaticBoardingService } from '../progression/automatic-boarding.service';
import { AutomaticRideProgressService } from '../progression/automatic-ride-progress.service';
import type { AutomaticRideProgressSteps } from '../progression/automatic-ride-progress.model';
import { BookingPassengerSeparation, BookingWait } from './booking-wait.entity';
import { BookingWaitingController } from './booking-waiting.controller';
import { BookingWaitingProgressService } from './booking-waiting-progress.service';
import { BookingWaitingService } from './booking-waiting.service';

const point = { type: 'Point' as const, coordinates: [15, -4] };
const booking = (overrides: Partial<Booking> = {}) =>
  ({
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
    pickedUp: false,
    pickedUpConfirmedByPassenger: false,
    paymentMode: TripPaymentMode.CASH,
    paymentStatus: BookingPaymentStatus.PENDING,
    paymentAmount: 10000,
    grossPaymentAmount: 10000,
    passengerOriginPoint: point,
    passengerCurrentLocation: point,
    passengerLastLocationUpdateAt: new Date(),
    trip: {
      id: 'trip',
      driverId: 'driver',
      status: TripStatus.ACTIVE,
      currentLocation: point,
      lastLocationUpdateAt: new Date(),
      departurePoint: point,
    },
    ...overrides,
  }) as Booking;

describe('waiting ledger wiring', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is registered in the bookings module, the entity list and the migration chain', () => {
    const metadata = (key: string) =>
      Reflect.getMetadata(key, BookingsModule) as unknown[];
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        BookingWaitingService,
        BookingWaitingProgressService,
      ]),
    );
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toContain(
      BookingWaitingController,
    );
    expect(typeOrmEntities).toEqual(
      expect.arrayContaining([BookingWait, BookingPassengerSeparation]),
    );
    // Later features may append migrations; this migration must remain registered exactly once.
    expect(
      databaseMigrations.filter(
        (migration) => migration === BookingWaitingAndStops1780000154000,
      ),
    ).toHaveLength(1);
  });

  it('runs for every booking before pickup and drop-off detection', async () => {
    const order: string[] = [];
    const subject = booking();
    const record = (name: string, value: unknown) =>
      jest.fn(() => {
        order.push(name);
        return Promise.resolve(value);
      });
    const steps = {
      checkAndNotifyDestinationProximity: record('proximity', undefined),
      detectPickupAwarenessEvents: jest.fn(() => []),
      tryConfirmAutomaticPickup: record('pickup', null),
      tryConfirmAutomaticNoShow: record('noShow', null),
      detectPassengerDestinationAwarenessEvent: record('destination', null),
      tryConfirmAutomaticDropoff: record('dropoff', null),
      tryCompleteTripAtDestination: record('trip', []),
    } as unknown as AutomaticRideProgressSteps;
    const waiting = {
      onRideProgress: jest.fn(() => {
        order.push('waiting');
        return Promise.resolve();
      }),
    };
    const service = new AutomaticRideProgressService(
      {
        findBookings: jest.fn().mockResolvedValue([subject]),
        enqueue: jest.fn(),
        confirmDropoff: jest.fn(),
      },
      { withRideSnapshot: jest.fn() } as never,
      waiting as never,
    );
    await service.evaluate('trip', {}, steps);
    expect(waiting.onRideProgress).toHaveBeenCalledWith(subject);
    expect(order).toEqual([
      'waiting',
      'pickup',
      'noShow',
      'destination',
      'dropoff',
      'trip',
    ]);
  });

  describe('automatic boarding', () => {
    const build = (waiting: Record<string, jest.Mock>) => {
      const repository = {
        hasApprovedPassengerKyc: jest.fn().mockResolvedValue(true),
        markDriverArrived: jest.fn().mockResolvedValue(undefined),
        confirmPickup: jest.fn().mockResolvedValue(true),
        markAbsence: jest.fn(),
      };
      const history = {
        getDriverLocationHistory: jest.fn().mockResolvedValue(null),
        getPassengerLocationHistory: jest.fn().mockResolvedValue(null),
        getBoardingCandidate: jest.fn().mockResolvedValue(null),
        saveBoardingCandidate: jest.fn().mockResolvedValue(undefined),
      };
      const config = {
        get: jest.fn().mockReturnValue(undefined),
      } as unknown as ConfigService;
      return {
        repository,
        service: new AutomaticBoardingService(
          repository,
          history as never,
          config,
          waiting as never,
        ),
      };
    };
    const detect = (decision: 'CONFIRM' | 'OBSERVE', createdAt?: string) =>
      jest.spyOn(detection, 'evaluateBoardingDetection').mockReturnValue({
        decision,
        candidate: createdAt
          ? { createdAt, origin: 'pickup', state: 'candidate' }
          : null,
        metrics: { confidenceScore: 90 },
      } as never);

    it('tells the passenger the waiting rule the first time the driver is at the pickup point', async () => {
      detect('OBSERVE');
      const waiting = {
        notifyDriverWaiting: jest.fn().mockResolvedValue(undefined),
        settlePickupWait: jest.fn(),
      };
      const { service, repository } = build(waiting);
      const subject = booking();
      await service.tryConfirmAutomaticPickup(subject, jest.fn());
      await service.tryConfirmAutomaticPickup(subject, jest.fn());
      expect(repository.markDriverArrived).toHaveBeenCalledTimes(1);
      expect(waiting.notifyDriverWaiting).toHaveBeenCalledTimes(1);
      expect(waiting.settlePickupWait).not.toHaveBeenCalled();
    });

    it('bills the pickup wait up to the moment both phones were together, before the pickup effects', async () => {
      const togetherSince = new Date(Date.now() - 120_000).toISOString();
      detect('CONFIRM', togetherSince);
      const order: string[] = [];
      const fare = {
        grossPaymentAmount: 10300,
        paymentAmount: 10300,
        waitingFeeAmount: 300,
        passengerPaymentRate: null,
      };
      const waiting = {
        notifyDriverWaiting: jest.fn().mockResolvedValue(undefined),
        settlePickupWait: jest.fn(() => {
          order.push('settle');
          return Promise.resolve(fare);
        }),
      };
      const subject = booking({
        driverPickupArrivedAt: new Date(Date.now() - 10 * 60_000),
      });
      const after = jest.fn((updated: Booking) => {
        order.push(`effects:${updated.paymentAmount}`);
        return Promise.resolve();
      });
      await expect(
        build(waiting).service.tryConfirmAutomaticPickup(subject, after),
      ).resolves.toMatchObject({ type: 'pickup_confirmed' });
      expect(waiting.settlePickupWait).toHaveBeenCalledWith(
        'booking',
        new Date(togetherSince),
      );
      expect(order).toEqual(['settle', 'effects:10300']);
      expect(subject).toMatchObject({
        pickedUp: true,
        waitingFeeAmount: 300,
        grossPaymentAmount: 10300,
      });
      expect(subject.pickupWaitSettledAt).toBeInstanceOf(Date);
    });

    it('still confirms the boarding when the wait cannot be settled or was never started', async () => {
      detect('CONFIRM');
      const waiting = {
        notifyDriverWaiting: jest.fn(),
        settlePickupWait: jest
          .fn()
          .mockRejectedValue(new Error('lock timeout')),
      };
      const waited = booking({
        driverPickupArrivedAt: new Date(Date.now() - 10 * 60_000),
      });
      const after = jest.fn().mockResolvedValue(undefined);
      await expect(
        build(waiting).service.tryConfirmAutomaticPickup(waited, after),
      ).resolves.toMatchObject({ type: 'pickup_confirmed' });
      expect(after).toHaveBeenCalled();
      expect(waited.paymentAmount).toBe(10000);
      // Driver never detected at the pickup point (boarding recovered during the ride): nothing to settle.
      const recovered = booking({
        trip: {
          ...booking().trip,
          currentLocation: { type: 'Point', coordinates: [15, -4.01] },
        },
      });
      waiting.settlePickupWait.mockClear();
      await build(waiting).service.tryConfirmAutomaticPickup(recovered, after);
      expect(waiting.settlePickupWait).not.toHaveBeenCalled();
    });
  });
});
