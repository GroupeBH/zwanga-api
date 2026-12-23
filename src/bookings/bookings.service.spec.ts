import { BadRequestException } from '@nestjs/common';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from './entities/booking.entity';
import { BookingsService } from './bookings.service';
import { BookingPaymentsService } from './payments/booking-payments.service';
import { TypeOrmBookingPaymentRepository } from './repositories/typeorm-booking-payment.repository';
import { RideAwarenessService } from './progression/ride-awareness.service';
import { AutomaticRideEffectsService } from './progression/automatic-ride-effects.service';
import { RideProgressNotificationsService } from './notifications/ride-progress-notifications.service';
import { TypeOrmRideAwarenessRepository } from './repositories/typeorm-ride-awareness.repository';
import { TypeOrmRideNotificationRepository } from './repositories/typeorm-ride-notification.repository';
import { AutomaticRideProgressService } from './progression/automatic-ride-progress.service';
import { AutomaticDropoffService } from './progression/automatic-dropoff.service';
import { AutomaticBoardingService } from './progression/automatic-boarding.service';
import { AutomaticBoardingAbsenceService } from './progression/automatic-boarding-absence.service';
import { AutomaticTripCompletionService } from './progression/automatic-trip-completion.service';
import { TypeOrmAutomaticBoardingRepository } from './repositories/typeorm-automatic-boarding.repository';
import { TypeOrmAutomaticTripCompletionRepository } from './repositories/typeorm-automatic-trip-completion.repository';
import { TypeOrmAutomaticRideProgressRepository } from './repositories/typeorm-automatic-ride-progress.repository';
import { CreateBookingService } from './commands/create-booking.service';
import { BookingCreationLocationService } from './booking-creation-location.service';
import { TypeOrmBookingCreationRepository } from './repositories/typeorm-booking-creation.repository';
import { BookingReadsService } from './queries/booking-reads.service';
import { TypeOrmBookingReadRepository } from './repositories/typeorm-booking-read.repository';
import { CancelBookingService } from './commands/cancel-booking.service';
import { TypeOrmBookingCancellationRepository } from './repositories/typeorm-booking-cancellation.repository';
import { ChangeBookingStatusService } from './commands/change-booking-status.service';
import { TypeOrmBookingDecisionRepository } from './repositories/typeorm-booking-decision.repository';
import { readRideProgressBookings } from './read-ride-progress';
jest.mock('./read-ride-progress');
import { scanFinancialIntegrity } from '../wallet/financial-integrity-scan';
jest.mock('../wallet/financial-integrity-scan');
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { KycStatus } from '../users/entities/kyc-document.entity';
import { User } from '../users/entities/user.entity';
import {
  PaymentMethod,
  PaymentPurpose,
  PaymentStatus,
} from '../payments/entities/payment-transaction.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { LocationHistoryService } from '../common/services/location-history.service';
import type { LocationHistorySnapshot } from '../common/services/location-history.service';
import { mergeHistoryReference } from '../../test/location-history-reference';

describe('BookingsService trip payments', () => {
  let bookingRepository: {
    query: jest.Mock;
    exists: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    count: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    manager?: unknown;
  };
  let tripRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    manager?: unknown;
  };
  let userRepository: { findOne: jest.Mock };
  let cacheService: { del: jest.Mock };
  let notificationService: { sendNotification: jest.Mock };
  let locationHistoryService: {
    recordPassengerLocation: jest.Mock;
    getDriverLocationHistory: jest.Mock;
    getPassengerLocationHistory: jest.Mock;
    getBoardingCandidate: jest.Mock;
    saveBoardingCandidate: jest.Mock;
  };
  let configService: { get: jest.Mock };
  let paymentsService: {
    initiatePayment: jest.Mock;
    checkPaymentStatus: jest.Mock;
    getClientPaymentMessage: jest.Mock;
    findTransactionById: jest.Mock;
    findLatestTransactionForRelatedEntity: jest.Mock;
    formatLogPayload: jest.Mock;
  };
  let walletService: {
    convertPointsToMoney: jest.Mock;
    payForBooking: jest.Mock;
    payForBookingWithManager: jest.Mock;
    refundBookingPayment: jest.Mock;
    creditBookingFareAdjustment: jest.Mock;
    awardLoyaltyForBooking: jest.Mock;
    awardBaseLoyaltyForBooking: jest.Mock;
    awardLoyaltyForCompletedTrip: jest.Mock;
  };
  let googleMapsService: { getDirections: jest.Mock };
  let driverSettlementsService: {
    recordCompletedBookingEarning: jest.Mock;
    recordCompletedBookingEarningWithManager: jest.Mock;
    notifyDriverTripRevenue: jest.Mock;
  };
  let referralsService: {
    awardBookingReward: jest.Mock;
    reverseBookingReward: jest.Mock;
  };
  let service: BookingsService;
  let boardingCandidates: Map<string, unknown>;
  let financialManager: {
    find: jest.Mock;
    exists: jest.Mock;
    update: jest.Mock;
    findOne: jest.Mock;
    count: jest.Mock;
    save: jest.Mock;
    query: jest.Mock;
    transaction: jest.Mock;
  };
  let dataSource: {
    transaction: jest.Mock;
    query: jest.Mock;
  };

  const booking = {
    id: 'booking-1',
    tripId: 'trip-1',
    passengerId: 'passenger-1',
    numberOfSeats: 2,
    status: BookingStatus.ACCEPTED,
    paymentStatus: BookingPaymentStatus.PENDING,
    paymentAmount: 5000,
    paymentCurrency: 'CDF',
    paymentMode: TripPaymentMode.ELECTRONIC,
    paymentReference: null,
    paymentTransactionId: null,
    paidAt: null,
    trip: {
      id: 'trip-1',
      status: TripStatus.PENDING,
      isFree: false,
      pricePerSeat: 2500,
      departureLocation: 'Gombe',
      arrivalLocation: "N'djili",
    },
  };

  beforeEach(() => {
    jest.mocked(scanFinancialIntegrity).mockResolvedValue({ unsafeAnomalies: 0, walletBalanceMismatches: 0 });
    bookingRepository = {
      query: jest.fn().mockResolvedValue([{ tripId: 'trip-1' }]),
      exists: jest.fn().mockResolvedValue(false),
      find: jest.fn(),
      findOne: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn((payload: unknown) => payload),
      save: jest.fn((payload: unknown) => Promise.resolve(payload)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      remove: jest.fn((payload: unknown) => Promise.resolve(payload)),
    };
    jest.mocked(readRideProgressBookings).mockImplementation(async () => bookingRepository.find());
    tripRepository = {
      findOne: jest.fn(),
      save: jest.fn((payload: unknown) => Promise.resolve(payload)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    userRepository = {
      findOne: jest.fn(),
    };
    cacheService = { del: jest.fn() };
    notificationService = {
      sendNotification: jest.fn().mockResolvedValue(true),
    };
    boardingCandidates = new Map<string, unknown>();
    locationHistoryService = {
      recordPassengerLocation: jest.fn().mockResolvedValue(undefined),
      getDriverLocationHistory: jest.fn().mockResolvedValue(null),
      getPassengerLocationHistory: jest.fn().mockResolvedValue(null),
      getBoardingCandidate: jest.fn(
        async (tripId: string, driverId: string, passengerId: string) =>
          boardingCandidates.get(`${tripId}:${driverId}:${passengerId}`) ??
          null,
      ),
      saveBoardingCandidate: jest.fn(
        async (
          tripId: string,
          driverId: string,
          passengerId: string,
          candidate: unknown,
        ) => {
          boardingCandidates.set(
            `${tripId}:${driverId}:${passengerId}`,
            candidate,
          );
        },
      ),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === 'FLEXPAY_CALLBACK_BASE_URL') {
          return 'https://api.zwanga.cd/api/v1';
        }
        if (key === 'FIRST_TRIP_SUBSIDY_ENABLED') {
          return 'false';
        }
        return undefined;
      }),
    };
    paymentsService = {
      initiatePayment: jest.fn(),
      checkPaymentStatus: jest.fn(),
      getClientPaymentMessage: jest.fn().mockReturnValue('Paiement confirme'),
      findTransactionById: jest.fn(),
      findLatestTransactionForRelatedEntity: jest.fn(),
      formatLogPayload: jest.fn((payload: unknown) => JSON.stringify(payload)),
    };
    walletService = {
      convertPointsToMoney: jest.fn((points: number) => points * 100),
      payForBooking: jest.fn(),
      payForBookingWithManager: jest.fn(),
      refundBookingPayment: jest.fn(),
      creditBookingFareAdjustment: jest.fn(),
      awardLoyaltyForBooking: jest.fn(),
      awardBaseLoyaltyForBooking: jest.fn(),
      awardLoyaltyForCompletedTrip: jest.fn(),
    };
    googleMapsService = {
      getDirections: jest.fn(),
    };
    driverSettlementsService = {
      recordCompletedBookingEarning: jest.fn(),
      recordCompletedBookingEarningWithManager: jest.fn(),
      notifyDriverTripRevenue: jest.fn().mockResolvedValue(null),
    };
    referralsService = {
      awardBookingReward: jest.fn().mockResolvedValue(null),
      reverseBookingReward: jest.fn().mockResolvedValue(null),
    };

    let lockedBooking: any = null;
    financialManager = {
      find: jest.fn().mockResolvedValue([]),
      exists: jest.fn().mockResolvedValue(false),
      update: jest.fn((entity, id, patch) => entity === Trip ? tripRepository.update(id, patch) : bookingRepository.update(id, patch)),
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn(work => work(financialManager)),
      findOne: jest.fn(async (entity: unknown, options: unknown) => {
        if (entity === User) return { isActive: true, status: 'active' };
        if (entity === Booking) {
          lockedBooking = await bookingRepository.findOne(options);
          return lockedBooking;
        }
        if (entity === Trip) {
          return (
            (await tripRepository.findOne(options)) ??
            lockedBooking?.trip ??
            booking.trip
          );
        }
        return null;
      }),
      count: jest.fn(async (entity: unknown, options: unknown) => {
        if (entity === Booking) {
          return bookingRepository.count(options);
        }
        return 0;
      }),
      save: jest.fn((payload: unknown) => bookingRepository.save(payload)),
    };
    dataSource = {
      transaction: jest.fn(
        (callback: (manager: typeof financialManager) => unknown) =>
          callback(financialManager),
      ),
      query: jest.fn().mockResolvedValue([]),
    };
    tripRepository.manager = dataSource;
    bookingRepository.manager = dataSource;
    const boardingRepository = new TypeOrmAutomaticBoardingRepository(bookingRepository as any, userRepository as any);
    const boarding = new AutomaticBoardingService(boardingRepository, locationHistoryService as any, configService as any);
    const rideNotifications = new RideProgressNotificationsService(
      new TypeOrmRideNotificationRepository(bookingRepository as any, userRepository as any), notificationService as any,
    );
    service = new BookingsService(
      bookingRepository as any,
      tripRepository as any,
      userRepository as any,
      {} as any,
      {} as any,
      cacheService as any,
      notificationService as any,
      {} as any,
      {} as any,
      {} as any,
      googleMapsService as any,
      configService as any,
      paymentsService as any,
      walletService as any,
      driverSettlementsService as any,
      referralsService as any,
      locationHistoryService as any,
      dataSource as any,
      new BookingReadsService(new TypeOrmBookingReadRepository(
        bookingRepository as any, tripRepository as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
        { find: jest.fn().mockResolvedValue([]) } as any,
      ), cacheService as any),
      new CancelBookingService(new TypeOrmBookingCancellationRepository(bookingRepository as any)),
      new ChangeBookingStatusService(new TypeOrmBookingDecisionRepository(bookingRepository as any), configService as any),
      new CreateBookingService(
        new TypeOrmBookingCreationRepository(bookingRepository as any, tripRepository as any, userRepository as any),
        new BookingCreationLocationService(googleMapsService as any), configService as any, walletService as any,
      ),
      new TypeOrmBookingCreationRepository(bookingRepository as any, tripRepository as any, userRepository as any),
      new AutomaticRideProgressService(
        new TypeOrmAutomaticRideProgressRepository(bookingRepository as any, dataSource as any),
        locationHistoryService as any,
      ),
      new AutomaticDropoffService(
        new TypeOrmAutomaticRideProgressRepository(bookingRepository as any, dataSource as any),
        locationHistoryService as any,
      ),
      boarding,
      new AutomaticBoardingAbsenceService(boardingRepository, boarding, configService as any),
      new AutomaticTripCompletionService(new TypeOrmAutomaticTripCompletionRepository(bookingRepository as any, tripRepository as any), locationHistoryService as any, boarding),
      new RideAwarenessService(new TypeOrmRideAwarenessRepository(bookingRepository as any), rideNotifications),
      rideNotifications,
      new AutomaticRideEffectsService(rideNotifications, cacheService as any, walletService as any, driverSettlementsService as any),
      new BookingPaymentsService(new TypeOrmBookingPaymentRepository(bookingRepository as any, dataSource as any), paymentsService as any, configService as any),
    );
  });

  it.each([
    { name: 'synchronized GPS', phase: 0, batch: false, offline: false },
    { name: 'GPS staggered by four seconds', phase: 4, batch: false, offline: false },
    { name: 'background batches every sixteen seconds', phase: 4, batch: true, offline: false },
    { name: 'passenger GPS lost before boarding', phase: 4, batch: false, offline: true },
  ])('simulates a continuous local ride: $name', async scenario => {
    const base = Date.parse('2026-11-16T09:00:00Z');
    jest.useFakeTimers({ now: base, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate',
      'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'hrtime', 'queueMicrotask'] });
    try {
      // Actual business services; only persistence and external effects are isolated.
      const memory = new Map<string, unknown>();
      const history = new LocationHistoryService({
        get: async (key: string) => memory.get(key) ?? null,
        getMany: async (keys: string[]) => keys.map(key => memory.get(key) ?? null),
        set: async (key: string, value: unknown) => { memory.set(key, value); },
        getClient: () => ({ evalSha: async (_sha: string, options: { keys: string[]; arguments: string[] }) => {
          const [key] = options.keys;
          const [current, native, batch] = options.arguments;
          memory.set(key, mergeHistoryReference(memory.get(key) as LocationHistorySnapshot ?? null,
            JSON.parse(current), JSON.parse(native), batch === '1'));
          return 1;
        } }),
      } as any);
      (service as any).locationHistoryService = history;
      (service as any).automaticProgress.locationHistoryService = history;
      (service as any).automaticDropoff.locationHistoryService = history;
      (service as any).automaticBoarding.locationHistoryService = history;
      (service as any).automaticCompletion.locationHistoryService = history;
      jest.spyOn((service as any).logger, 'log').mockImplementation(() => {});
      jest.spyOn((service as any).logger, 'debug').mockImplementation(() => {});
      jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
      for (const method of ['notifySelectedEmergencyContacts', 'notifyDriverEmergencyContactsOnPickup',
        'notifyPassengerAboutAutomaticPickupConfirmation', 'notifyDriverAboutAutomaticPickupConfirmation',
        'notifyPassengerAboutAutomaticDropoffConfirmation', 'notifyDriverAboutAutomaticDropoffConfirmation',
        'touchTripInteraction']) jest.spyOn(method.includes('AboutAutomatic') ? (service as any).rideNotifications : service as any, method).mockResolvedValue(undefined);
      const point = (meters: number) => ({ type: 'Point' as const,
        coordinates: [15.3 + meters / (111195 * Math.cos(-4.3 * Math.PI / 180)), -4.3] });
      const trip = { ...booking.trip, id: 'trip-1', driverId: 'driver-1', status: TripStatus.ACTIVE,
        startedAt: new Date(base), departurePoint: point(0), arrivalPoint: point(1800),
        currentLocation: point(-160), lastLocationUpdateAt: new Date(base),
        destinationApproachNotifiedAt: null, destinationReachedAt: null };
      const passenger = { ...booking, trip, paymentMode: TripPaymentMode.CASH,
        paymentStatus: BookingPaymentStatus.NOT_REQUIRED, pickedUp: false, droppedOff: false,
        pickedUpConfirmedByPassenger: false, droppedOffConfirmedByPassenger: false,
        passengerOriginPoint: point(0), passengerDestinationPoint: point(1800),
        passengerCurrentLocation: point(0), passengerLastLocationUpdateAt: new Date(base) } as unknown as Booking;
      bookingRepository.find.mockImplementation(async () =>
        [BookingStatus.ACCEPTED, BookingStatus.NO_SHOW, BookingStatus.BOARDING_UNCERTAIN].includes(passenger.status)
          ? [passenger] : []);
      bookingRepository.findOne.mockResolvedValue(passenger);
      tripRepository.findOne.mockResolvedValue(trip);
      bookingRepository.count.mockImplementation(async () =>
        passenger.status === BookingStatus.ACCEPTED && !passenger.droppedOff ? 1 : 0);
      const timeline: { second: number; type: string; method?: string }[] = [];
      let driverBatch: {latitude: number; longitude: number; accuracy: number; recordedAt: string}[] = [];
      let passengerBatch: typeof driverBatch = [];
      for (let second = 0; second <= 240; second += 4) {
        jest.setSystemTime(base + second * 1000);
        let delivered = false;
        if (second % 8 === 0) {
          const meters = second <= 16 ? -160 + second * 10 : Math.max(0, second - 24) * 10;
          const coordinate = point(meters);
          driverBatch.push({ latitude: -4.3, longitude: coordinate.coordinates[0], accuracy: 5, recordedAt: new Date().toISOString() });
          if (!scenario.batch || second % 16 === 0) {
            trip.currentLocation = coordinate; trip.lastLocationUpdateAt = new Date();
            await history.recordDriverLocation(trip.id, -4.3, coordinate.coordinates[0], new Date(),
              { accuracyMeters: 5, samples: driverBatch });
            driverBatch = []; delivered = true;
          }
        }
        if (second % 8 === scenario.phase && (!scenario.offline || second <= 20)) {
          const coordinate = point(Math.min(1800, Math.max(0, second - 24) * 10));
          passengerBatch.push({ latitude: -4.3, longitude: coordinate.coordinates[0], accuracy: 5, recordedAt: new Date().toISOString() });
          if (!scenario.batch || second % 16 === scenario.phase) {
            passenger.passengerCurrentLocation = coordinate; passenger.passengerLastLocationUpdateAt = new Date();
            await history.recordPassengerLocation(passenger.id, -4.3, coordinate.coordinates[0], new Date(),
              { accuracyMeters: 5, samples: passengerBatch });
            passengerBatch = []; delivered = true;
          }
        }
        if (!delivered) continue;
        const result = await service.evaluateAutomaticRideProgressForTrip(trip.id);
        for (const event of result.events) {
          if (['pickup_confirmed', 'dropoff_confirmed', 'driver_arrived_destination', 'passenger_boarding_uncertain'].includes(event.type))
            timeline.push({ second, type: event.type, method: event.detectionMethod });
        }
        if (second < 24) expect(passenger.pickedUp).toBe(false);
        expect(paymentsService.initiatePayment).not.toHaveBeenCalled();
        expect(walletService.payForBooking).not.toHaveBeenCalled();
      }
      if (scenario.offline) {
        expect(passenger.pickedUp).toBe(false);
        expect(passenger.droppedOff).toBe(false);
        expect(timeline.some(e => e.type === 'pickup_confirmed' || e.type === 'dropoff_confirmed')).toBe(false);
        expect(driverSettlementsService.recordCompletedBookingEarning).not.toHaveBeenCalled();
      } else {
        expect(timeline.filter(e => e.type === 'pickup_confirmed')).toHaveLength(1);
        expect(timeline.filter(e => e.type === 'dropoff_confirmed')).toHaveLength(1);
        expect(timeline.filter(e => e.type === 'driver_arrived_destination')).toHaveLength(1);
        expect(timeline.find(e => e.type === 'pickup_confirmed')!.second).toBeLessThan(200);
        expect(timeline.find(e => e.type === 'dropoff_confirmed')).toEqual({
          second: scenario.batch ? 212 : 208, type: 'dropoff_confirmed', method: 'automatic_driver_destination_passage' });
        expect(passenger.status).toBe(BookingStatus.COMPLETED);
        expect(trip.status).toBe(TripStatus.COMPLETED);
        expect(passenger.paidAt).toBeNull();
      }
      console.info('LOCAL_RIDE_SIMULATION', JSON.stringify({ scenario: scenario.name, timeline,
        bookingStatus: passenger.status, tripStatus: trip.status, paid: Boolean(passenger.paidAt) }));
    } finally {
      jest.useRealTimers();
      jest.restoreAllMocks();
    }
  });

  it('marks a pending private trip as cancelled when its passenger cancels', async () => {
    const privateTrip = {
      id: 'private-trip-1',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      startedAt: null,
      completedAt: null,
      isPrivate: true,
      totalSeats: 1,
      availableSeats: 0,
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
    };
    const privateBooking = {
      id: 'private-booking-1',
      tripId: privateTrip.id,
      trip: privateTrip,
      passengerId: 'passenger-1',
      passenger: { firstName: 'Alice', lastName: 'Test' },
      numberOfSeats: 1,
      status: BookingStatus.ACCEPTED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      cancelledAt: null,
    };
    bookingRepository.findOne.mockResolvedValue(privateBooking);
    tripRepository.findOne.mockResolvedValue(privateTrip);
    const cancellationQuery: any = { getOne: async () => privateBooking };
    for (const method of ['addSelect', 'where', 'setLock']) cancellationQuery[method] = () => cancellationQuery;
    bookingRepository.manager = { transaction: async work => work({
      findOne: async () => privateTrip,
      getRepository: () => ({ createQueryBuilder: () => cancellationQuery }),
      save: async (_entity, row) => bookingRepository.save(row),
    }) };
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(1);

    await service.cancel(privateBooking.id, privateBooking.passengerId);

    expect(privateBooking.status).toBe(BookingStatus.CANCELLED);
    expect(privateTrip.status).toBe(TripStatus.CANCELLED);
    expect(privateTrip.completedAt).toBeNull();
    expect(tripRepository.update).toHaveBeenCalledWith(privateTrip.id, { status: TripStatus.CANCELLED });
  });

  it('blocks cancellation by the selected driver for a request-linked booking', async () => {
    const privateTrip = {
      id: 'private-trip-2',
      tripRequestId: 'request-1',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      startedAt: null,
      isPrivate: true,
      totalSeats: 1,
      availableSeats: 0,
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
    };
    const privateBooking = {
      id: 'private-booking-2',
      tripId: privateTrip.id,
      trip: privateTrip,
      passengerId: 'passenger-1',
      passenger: {
        firstName: 'Alice',
        lastName: 'Test',
        fcmToken: null,
      },
      numberOfSeats: 1,
      status: BookingStatus.ACCEPTED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      cancelledAt: null,
    };
    bookingRepository.findOne.mockResolvedValue(privateBooking);

    await expect(
      service.cancel(privateBooking.id, privateTrip.driverId),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(privateBooking.status).toBe(BookingStatus.ACCEPTED);
    expect(tripRepository.findOne).not.toHaveBeenCalled();
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('blocks rejection by the selected driver for a request-linked booking', async () => {
    const linkedTrip = {
      id: 'private-trip-3',
      tripRequestId: 'request-1',
      driverId: 'driver-1',
      status: TripStatus.PENDING,
    };
    const linkedBooking = {
      id: 'private-booking-3',
      tripId: linkedTrip.id,
      passengerId: 'passenger-1',
      numberOfSeats: 1,
      status: BookingStatus.ACCEPTED,
    };
    const transactionalManager = {
      getRepository: jest.fn((entity: unknown) =>
        entity === Booking ? bookingRepository : tripRepository,
      ),
    };
    bookingRepository.manager = {
      transaction: jest.fn(
        (work: (manager: typeof transactionalManager) => Promise<unknown>) =>
          work(transactionalManager),
      ),
    };
    bookingRepository.findOne.mockResolvedValue(linkedBooking);
    tripRepository.findOne.mockResolvedValue(linkedTrip);

    await expect(
      service.updateStatus(linkedBooking.id, linkedTrip.driverId, {
        status: BookingStatus.REJECTED,
        rejectionReason: 'Je ne peux plus assurer ce trajet',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(bookingRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  const buildLocationHistory = (
    previousCoordinates: [number, number],
    currentCoordinates: [number, number],
    recordedAt: Date,
  ) => {
    const previous = {
      longitude: previousCoordinates[0],
      latitude: previousCoordinates[1],
      recordedAt: recordedAt.toISOString(),
      accuracyMeters: 5,
      speedMetersPerSecond: 0,
      headingDegrees: null,
    };
    const current = {
      longitude: currentCoordinates[0],
      latitude: currentCoordinates[1],
      recordedAt: recordedAt.toISOString(),
      accuracyMeters: 5,
      speedMetersPerSecond: 0,
      headingDegrees: null,
    };
    return { previous, current, samples: [previous, current] };
  };

  it.each([
    TripPaymentMode.ELECTRONIC,
    TripPaymentMode.POINTS,
    TripPaymentMode.CASH,
  ])(
    'charges only the travelled kilometers after an interruption paid by %s',
    async (paymentMode) => {
      const originPoint = {
        type: 'Point' as const,
        coordinates: [15.2663, -4.325],
      };
      const destinationPoint = {
        type: 'Point' as const,
        coordinates: [15.3663, -4.425],
      };
      const interruptionPoint = {
        type: 'Point' as const,
        coordinates: [15.3063, -4.365],
      };
      const interruptedBooking = {
        ...booking,
        numberOfSeats: 1,
        pickedUp: true,
        paymentMode,
        paymentStatus:
          paymentMode === TripPaymentMode.CASH
            ? BookingPaymentStatus.NOT_REQUIRED
            : BookingPaymentStatus.SUCCEEDED,
        paymentAmount: 10000,
        passengerOriginPoint: originPoint,
        passengerDestinationPoint: destinationPoint,
        trip: {
          ...booking.trip,
          driverId: 'driver-1',
          status: TripStatus.ACTIVE,
          pricePerSeat: 10000,
          departurePoint: originPoint,
          arrivalPoint: destinationPoint,
          currentLocation: interruptionPoint,
          lastLocationUpdateAt: new Date(),
        },
      };
      bookingRepository.findOne.mockResolvedValue(interruptedBooking);
      googleMapsService.getDirections
        .mockResolvedValueOnce({
          routes: [{ legs: [{ distance: 10000 }] }],
        })
        .mockResolvedValueOnce({
          routes: [{ legs: [{ distance: 4000 }] }],
        });
      jest
        .spyOn(service as any, 'touchTripInteraction')
        .mockResolvedValue(undefined);

      const request = { id: 'request', status: 'pending' };
      Object.assign(service, {
        passengerTripInterruptionRepository: { findOne: jest.fn().mockResolvedValue(request) },
        notifyPassengerAboutPassengerInterruptionDecision: jest.fn(),
        findOne: jest.fn().mockResolvedValue(interruptedBooking),
      });
      financialManager.findOne
        .mockResolvedValueOnce(interruptedBooking.trip)
        .mockResolvedValueOnce(interruptedBooking)
        .mockResolvedValueOnce(request);
      const result = await service.confirmPassengerTripInterruption('booking-1', 'driver-1');

      expect(result).toEqual(
        expect.objectContaining({
          status: BookingStatus.COMPLETED,
          originalPaymentAmount: 10000,
          paymentAmount: 4000,
          plannedDistanceMeters: 10000,
          travelledDistanceMeters: 4000,
          pricePerKilometer: 1000,
          fareAdjustmentAmount: 6000,
          fareAdjustedAt: expect.any(Date),
        }),
      );
      if (paymentMode === TripPaymentMode.CASH) {
        expect(
          walletService.creditBookingFareAdjustment,
        ).not.toHaveBeenCalled();
      } else {
        expect(walletService.creditBookingFareAdjustment).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'booking-1', paymentAmount: 4000 }),
          6000,
        );
      }
      expect(walletService.awardLoyaltyForBooking).toHaveBeenCalledWith(
        expect.objectContaining({ paymentAmount: 4000 }),
        4000,
      );
      expect(
        driverSettlementsService.recordCompletedBookingEarning,
      ).toHaveBeenCalledWith(expect.objectContaining({ paymentAmount: 4000 }));
    },
  );

  it('calculates the booking amount on the backend when initiating payment', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
    });
    paymentsService.initiatePayment.mockResolvedValue({
      id: 'payment-1',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.INITIATED,
      reference: 'TRIP123',
      orderNumber: 'ORDER123',
      providerStatusCode: '0',
      providerMessage: 'Demande envoyee',
      paymentUrl: null,
      amount: 5000,
      currency: 'CDF',
      paidAt: null,
    });

    const result = await service.initiateBookingPayment(
      'booking-1',
      'passenger-1',
      {
        method: PaymentMethod.MOBILE_MONEY,
        phone: '+243891234567',
      },
    );

    expect(paymentsService.initiatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'passenger-1',
        purpose: PaymentPurpose.TRIP_BOOKING,
        relatedEntityType: 'booking',
        relatedEntityId: 'booking-1',
        method: PaymentMethod.MOBILE_MONEY,
        amount: 5000,
        currency: 'CDF',
        callbackUrl: 'https://api.zwanga.cd/api/v1/bookings/flexpay/callback',
      }),
    );
    expect(result.booking.paymentStatus).toBe(BookingPaymentStatus.INITIATED);
    expect(result.payment.amount).toBe(5000);
  });

  it.each([undefined, 7000])('reserves the existing first-trip subsidy without applying a proposed price before consent (%s)', async proposedPricePerSeat => {
    configService.get.mockImplementation((key: string) => {
      if (key === 'FLEXPAY_CALLBACK_BASE_URL') {
        return 'https://api.zwanga.cd/api/v1';
      }
      if (key === 'FIRST_TRIP_SUBSIDY_ENABLED') {
        return 'true';
      }
      if (key === 'FIRST_TRIP_PASSENGER_PAYMENT_RATE') {
        return '0.40';
      }
      return undefined;
    });
    const point = {
      type: 'Point' as const,
      coordinates: [15.3663, -4.425],
    };
    tripRepository.findOne.mockResolvedValue({
      id: 'trip-first',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      isFree: false,
      pricePerSeat: 10000,
      totalSeats: 3,
      availableSeats: 3,
      bookings: [],
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: point,
      arrivalPoint: point,
    });
    bookingRepository.findOne.mockResolvedValue(null);
    bookingRepository.count.mockResolvedValue(0);
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(3);

    const result = await service.create('new-passenger', {
      tripId: 'trip-first',
      numberOfSeats: 1,
      proposedPricePerSeat,
      paymentMode: TripPaymentMode.ELECTRONIC,
    });

    expect(result).toEqual(
      expect.objectContaining({
        paymentAmount: 4000,
        grossPaymentAmount: 10000,
        proposedPricePerSeat: proposedPricePerSeat ?? null,
        firstTripSubsidyApplied: true,
        passengerPaymentRate: 0.4,
        zwangaSubsidyAmount: 6000,
      }),
    );
  });

  it('rejects a booking when the trip requires passenger KYC and the passenger is not approved', async () => {
    tripRepository.findOne.mockResolvedValue({
      id: 'trip-kyc',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      isFree: false,
      requiresPassengerKyc: true,
      pricePerSeat: 5000,
      totalSeats: 2,
      availableSeats: 2,
      bookings: [],
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: null,
      arrivalPoint: null,
    });
    userRepository.findOne.mockResolvedValue({
      id: 'passenger-1',
      kycDocuments: [{ status: KycStatus.PENDING }],
    });

    await expect(
      service.create('passenger-1', {
        tripId: 'trip-kyc',
        numberOfSeats: 1,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PASSENGER_KYC_REQUIRED',
        action: 'complete_kyc',
        tripId: 'trip-kyc',
      }),
    });

    expect(bookingRepository.create).not.toHaveBeenCalled();
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('allows an approved passenger to book more than two available seats', async () => {
    tripRepository.findOne.mockResolvedValue({
      id: 'trip-extra-seats',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      isFree: false,
      requiresPassengerKyc: false,
      pricePerSeat: 2500,
      totalSeats: 4,
      availableSeats: 4,
      bookings: [],
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: { type: 'Point', coordinates: [15.3, -4.32] },
      arrivalPoint: { type: 'Point', coordinates: [15.35, -4.34] },
    });
    userRepository.findOne.mockResolvedValue({
      id: 'passenger-approved',
      kycDocuments: [{ status: KycStatus.APPROVED }],
    });
    bookingRepository.findOne.mockResolvedValue(null);
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(1);

    const result = await service.create('passenger-approved', {
      tripId: 'trip-extra-seats',
      numberOfSeats: 3,
    });

    expect(result).toEqual(expect.objectContaining({ numberOfSeats: 3 }));
    expect(bookingRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        passengerId: 'passenger-approved',
        numberOfSeats: 3,
      }),
    );
  });

  it('requires an approved KYC to book more than two seats', async () => {
    userRepository.findOne.mockResolvedValue({
      id: 'passenger-unverified',
      kycDocuments: [{ status: KycStatus.REJECTED }],
    });

    await expect(
      service.create('passenger-unverified', {
        tripId: 'trip-extra-seats',
        numberOfSeats: 3,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PASSENGER_KYC_REQUIRED',
        action: 'complete_kyc',
        reason: 'extra_seats',
        maximumSeatsWithoutKyc: 2,
      }),
    });

    expect(tripRepository.findOne).not.toHaveBeenCalled();
    expect(bookingRepository.create).not.toHaveBeenCalled();
  });

  it('does not apply the first-trip subsidy when the passenger already completed a ride', async () => {
    configService.get.mockImplementation((key: string) => {
      if (key === 'FLEXPAY_CALLBACK_BASE_URL') {
        return 'https://api.zwanga.cd/api/v1';
      }
      if (key === 'FIRST_TRIP_SUBSIDY_ENABLED') {
        return 'true';
      }
      return undefined;
    });
    const point = {
      type: 'Point' as const,
      coordinates: [15.3663, -4.425],
    };
    tripRepository.findOne.mockResolvedValue({
      id: 'trip-not-first',
      driverId: 'driver-1',
      driver: { id: 'driver-1', fcmToken: null },
      status: TripStatus.PENDING,
      isFree: false,
      pricePerSeat: 10000,
      totalSeats: 3,
      availableSeats: 3,
      bookings: [],
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: point,
      arrivalPoint: point,
    });
    bookingRepository.findOne.mockResolvedValue(null);
    bookingRepository.count.mockResolvedValueOnce(1);
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(3);

    const result = await service.create('existing-passenger', {
      tripId: 'trip-not-first',
      numberOfSeats: 1,
      paymentMode: TripPaymentMode.ELECTRONIC,
    });

    expect(result).toEqual(
      expect.objectContaining({
        paymentAmount: 10000,
        grossPaymentAmount: 10000,
        firstTripSubsidyApplied: false,
        passengerPaymentRate: null,
        zwangaSubsidyAmount: 0,
      }),
    );
  });

  it('preserves a distance-adjusted fare when initiating payment after arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentAmount: 2000,
      fareAdjustedAt: new Date('2026-08-21T10:00:00.000Z'),
    });
    paymentsService.initiatePayment.mockResolvedValue({
      id: 'payment-adjusted',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.INITIATED,
      reference: 'TRIP-ADJUSTED',
      orderNumber: 'ORDER-ADJUSTED',
      providerStatusCode: '0',
      providerMessage: 'Demande envoyee',
      paymentUrl: null,
      amount: 2000,
      currency: 'CDF',
      paidAt: null,
    });

    await service.initiateBookingPayment('booking-1', 'passenger-1', {
      method: PaymentMethod.MOBILE_MONEY,
      phone: '+243891234567',
    });

    expect(paymentsService.initiatePayment).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2000 }),
    );
  });

  it('rejects electronic payment before passenger arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({ ...booking });

    await expect(
      service.initiateBookingPayment('booking-1', 'passenger-1', {
        method: PaymentMethod.MOBILE_MONEY,
        phone: '+243891234567',
      }),
    ).rejects.toThrow('1000 mètres');

    expect(paymentsService.initiatePayment).not.toHaveBeenCalled();
  });

  it('allows payment after passenger-only arrival and reuses a pending transaction on retry', async () => {
    const arrived = {
      ...booking, trip: { ...booking.trip, status: TripStatus.ACTIVE },
      status: BookingStatus.COMPLETED, pickedUp: true, droppedOff: true,
      droppedOffConfirmedByPassenger: true, dropoffDetectionMethod: 'manual_passenger_confirmation',
      rideDeclarations: { dropoff: { passenger: { decision: 'confirm' } } },
    };
    const payment = {
      id: 'payment-arrival', method: PaymentMethod.MOBILE_MONEY, status: PaymentStatus.INITIATED,
      reference: 'TRIP-ARRIVAL', orderNumber: 'ORDER-ARRIVAL', amount: 5000, currency: 'CDF', paidAt: null,
    };
    bookingRepository.findOne.mockResolvedValue(arrived);
    paymentsService.initiatePayment.mockResolvedValue(payment);
    const dto = { method: PaymentMethod.MOBILE_MONEY, phone: '+243000000000' };

    const first = await service.initiateBookingPayment('booking-1', 'passenger-1', dto);
    expect(first.booking.paymentStatus).toBe(BookingPaymentStatus.INITIATED);
    expect(paymentsService.initiatePayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 5000 }));
    expect(arrived.rideDeclarations.dropoff).not.toHaveProperty('driver');

    paymentsService.findTransactionById.mockResolvedValue(payment);
    const retry = await service.initiateBookingPayment('booking-1', 'passenger-1', dto);
    expect(retry.booking.paymentTransactionId).toBe(payment.id);
    expect(paymentsService.initiatePayment).toHaveBeenCalledTimes(1);

    await expect(service.initiateBookingPayment('booking-1', 'another-passenger', dto)).rejects.toThrow('Acces refuse');
    expect(paymentsService.initiatePayment).toHaveBeenCalledTimes(1);
  });

  it('lets a cash booking switch to mobile money payment', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
    });
    paymentsService.initiatePayment.mockResolvedValue({
      id: 'payment-1',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.INITIATED,
      reference: 'TRIP123',
      orderNumber: 'ORDER123',
      providerStatusCode: '0',
      providerMessage: 'Demande envoyee',
      paymentUrl: null,
      amount: 5000,
      currency: 'CDF',
      paidAt: null,
    });

    const result = await service.initiateBookingPayment(
      'booking-1',
      'passenger-1',
      {
        method: PaymentMethod.MOBILE_MONEY,
        phone: '+243891234567',
      },
    );

    expect(paymentsService.initiatePayment).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'passenger-1',
        purpose: PaymentPurpose.TRIP_BOOKING,
        method: PaymentMethod.MOBILE_MONEY,
        amount: 5000,
        currency: 'CDF',
      }),
    );
    expect(bookingRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMode: TripPaymentMode.ELECTRONIC,
        paymentStatus: BookingPaymentStatus.INITIATED,
        paymentReference: 'TRIP123',
        paymentTransactionId: 'payment-1',
      }),
    );
    expect(result.booking).toEqual(
      expect.objectContaining({
        paymentMode: TripPaymentMode.ELECTRONIC,
        paymentStatus: BookingPaymentStatus.INITIATED,
      }),
    );
  });

  it('rejects FlexPay for a booking already paid with points', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.SUCCEEDED,
    });

    await expect(
      service.initiateBookingPayment('booking-1', 'passenger-1', {
        method: PaymentMethod.MOBILE_MONEY,
        phone: '+243891234567',
      }),
    ).rejects.toThrow('jetons Zwanga');

    expect(paymentsService.initiatePayment).not.toHaveBeenCalled();
  });

  it('records points as the selected mode without debiting before arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
    });

    const result = await service.updatePaymentMode(
      'booking-1',
      'passenger-1',
      TripPaymentMode.POINTS,
    );

    expect(walletService.payForBooking).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        paymentMode: TripPaymentMode.POINTS,
        paymentAmount: 5000,
        paymentCurrency: 'CDF',
        paymentStatus: BookingPaymentStatus.PENDING,
      }),
    );
    expect(result.paidAt).toBeNull();
    expect(paymentsService.initiatePayment).not.toHaveBeenCalled();
  });

  it('debits the selected points only after passenger arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.PENDING,
    });

    const result = await service.updatePaymentMode(
      'booking-1',
      'passenger-1',
      TripPaymentMode.POINTS,
    );

    expect(walletService.payForBookingWithManager).toHaveBeenCalledWith(
      financialManager,
      expect.objectContaining({ id: 'booking-1', passengerId: 'passenger-1' }),
      5000,
    );
    expect(
      driverSettlementsService.recordCompletedBookingEarningWithManager,
    ).toHaveBeenCalledWith(
      financialManager,
      expect.objectContaining({ id: 'booking-1' }),
    );
    expect(result).toEqual(
      expect.objectContaining({
        paymentMode: TripPaymentMode.POINTS,
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
        paidAt: expect.any(Date),
      }),
    );
  });

  it('debits only the distance-adjusted amount in points after arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.PENDING,
      paymentAmount: 2000,
      fareAdjustedAt: new Date('2026-08-21T10:00:00.000Z'),
    });

    const result = await service.updatePaymentMode(
      'booking-1',
      'passenger-1',
      TripPaymentMode.POINTS,
    );

    expect(walletService.payForBookingWithManager).toHaveBeenCalledWith(
      financialManager,
      expect.objectContaining({ id: 'booking-1' }),
      2000,
    );
    expect(result.paymentAmount).toBe(2000);
  });

  it.each([
    { discounted: true, paymentMode: TripPaymentMode.CASH, passengerAmount: 580, subsidyAmount: 870 },
    { discounted: true, paymentMode: TripPaymentMode.POINTS, passengerAmount: 580, subsidyAmount: 870 },
    { discounted: true, paymentMode: TripPaymentMode.ELECTRONIC, passengerAmount: 580, subsidyAmount: 870 },
    { discounted: false, paymentMode: TripPaymentMode.POINTS, passengerAmount: 1450, subsidyAmount: 0 },
  ])('keeps the server fare when paying a 1450 CDF trip in tokens: %j', async ({ discounted, paymentMode, passengerAmount, subsidyAmount }) => {
    const source = {
      ...booking, numberOfSeats: 1, status: BookingStatus.COMPLETED, droppedOff: true,
      paymentMode, paymentAmount: passengerAmount, grossPaymentAmount: 1450,
      firstTripSubsidyApplied: discounted, passengerPaymentRate: discounted ? 0.4 : null,
      zwangaSubsidyAmount: subsidyAmount,
      trip: { ...booking.trip, pricePerSeat: 1450 },
    };
    bookingRepository.findOne.mockResolvedValue(source);

    const result = await service.updatePaymentMode(source.id, source.passengerId, TripPaymentMode.POINTS);

    expect(walletService.payForBookingWithManager).toHaveBeenCalledTimes(1);
    expect(walletService.payForBookingWithManager).toHaveBeenCalledWith(financialManager,
      expect.objectContaining({ grossPaymentAmount: 1450, paymentAmount: passengerAmount }), passengerAmount);
    expect(result).toEqual(expect.objectContaining({ paymentStatus: BookingPaymentStatus.SUCCEEDED,
      paymentAmount: passengerAmount, grossPaymentAmount: 1450, zwangaSubsidyAmount: subsidyAmount }));
    expect(driverSettlementsService.recordCompletedBookingEarningWithManager).toHaveBeenCalledWith(
      financialManager, expect.objectContaining({ grossPaymentAmount: 1450, zwangaSubsidyAmount: subsidyAmount }));
    expect(paymentsService.initiatePayment).not.toHaveBeenCalled();
    await expect(service.updatePaymentMode(source.id, source.passengerId, TripPaymentMode.POINTS))
      .rejects.toThrow('Impossible de changer un paiement déjà confirmé');
    expect(walletService.payForBookingWithManager).toHaveBeenCalledTimes(1);
  });

  it('fails the whole token settlement when the driver earning cannot be written', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.PENDING,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });
    driverSettlementsService.recordCompletedBookingEarningWithManager.mockRejectedValue(
      new Error('driver earning write failed'),
    );

    await expect(
      service.updatePaymentMode(
        'booking-1',
        'passenger-1',
        TripPaymentMode.POINTS,
      ),
    ).rejects.toThrow('driver earning write failed');

    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(walletService.payForBookingWithManager).toHaveBeenCalledWith(
      financialManager,
      expect.objectContaining({ id: 'booking-1' }),
      5000,
    );
    expect(
      driverSettlementsService.recordCompletedBookingEarning,
    ).not.toHaveBeenCalled();
  });

  it('repairs a proven debit without creating a background debit', async () => {
    const strandedBooking = {
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.PENDING,
      cashCommissionTokenValue: 10,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    };
    dataSource.query
      .mockResolvedValueOnce([{ name: 'token-settlement-reconciliation' }])
      .mockResolvedValueOnce([{ id: 'booking-1' }])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ count: 0 }]);
    bookingRepository.findOne.mockResolvedValue(strandedBooking);
    financialManager.find.mockResolvedValue([{ type: 'booking_payment', amount: -500, currency: 'PTS', createdAt: new Date() }]);
    driverSettlementsService.recordCompletedBookingEarningWithManager.mockResolvedValue({ id: 'earning-1' });

    const result = await service.reconcileTokenTripSettlements();

    expect(result).toEqual({
      inspected: 1,
      repaired: 1,
      failed: 0,
      unsafeAnomalies: 0,
      walletBalanceMismatches: 0,
    });
    expect(walletService.payForBookingWithManager).not.toHaveBeenCalled();
    expect(driverSettlementsService.recordCompletedBookingEarningWithManager).toHaveBeenCalledWith(
      financialManager, expect.objectContaining({ id: 'booking-1', paymentStatus: BookingPaymentStatus.SUCCEEDED }),
    );
    expect(walletService.payForBooking).not.toHaveBeenCalled();
  });

  it('reports a paid-without-ledger anomaly without debiting automatically', async () => {
    jest.mocked(scanFinancialIntegrity).mockResolvedValueOnce({ unsafeAnomalies: 2, walletBalanceMismatches: 0 });
    dataSource.query
      .mockResolvedValueOnce([{ name: 'token-settlement-reconciliation' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 2 }])
      .mockResolvedValueOnce([{ count: 0 }]);

    const result = await service.reconcileTokenTripSettlements();

    expect(result.unsafeAnomalies).toBe(2);
    expect(walletService.payForBookingWithManager).not.toHaveBeenCalled();
    expect(walletService.payForBooking).not.toHaveBeenCalled();
  });

  it.each([true, false])('only counts a paid booking as repaired when its earning exists (created=%s)', async created => {
    bookingRepository.findOne.mockResolvedValue({ ...booking, status: BookingStatus.COMPLETED,
      paymentStatus: BookingPaymentStatus.SUCCEEDED, paymentMode: TripPaymentMode.POINTS,
      cashCommissionTokenValue: 10, trip: { ...booking.trip, driverId: 'driver-1' } });
    dataSource.query.mockResolvedValueOnce([{ name: 'token-settlement-reconciliation' }]).mockResolvedValueOnce([{ id: booking.id }]).mockResolvedValue([]);
    financialManager.find.mockResolvedValue([{ type: 'booking_payment', amount: -500, currency: 'PTS', createdAt: new Date() }]);
    driverSettlementsService.recordCompletedBookingEarningWithManager.mockResolvedValue(created ? { id: 'earning' } : null);
    expect(await service.reconcileTokenTripSettlements()).toMatchObject({ repaired: created ? 1 : 0, failed: created ? 0 : 1 });
    expect(walletService.payForBookingWithManager).not.toHaveBeenCalled();
  });

  it('keeps the booking unpaid when the points balance is insufficient', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentMode: TripPaymentMode.POINTS,
      paymentStatus: BookingPaymentStatus.PENDING,
    });
    walletService.payForBookingWithManager.mockRejectedValue(
      new Error('Solde de jetons insuffisant pour payer ce trajet'),
    );

    await expect(
      service.updatePaymentMode(
        'booking-1',
        'passenger-1',
        TripPaymentMode.POINTS,
      ),
    ).rejects.toThrow('Solde de jetons insuffisant');

    expect(bookingRepository.save).not.toHaveBeenCalledWith(
      expect.objectContaining({
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
      }),
    );
    expect(
      driverSettlementsService.recordCompletedBookingEarningWithManager,
    ).not.toHaveBeenCalled();
  });

  it('marks the booking paid after a successful FlexPay status check', async () => {
    const paidAt = new Date('2026-06-29T10:00:00.000Z');
    const payment = {
      id: 'payment-1',
      purpose: PaymentPurpose.TRIP_BOOKING,
      relatedEntityType: 'booking',
      relatedEntityId: 'booking-1',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.SUCCEEDED,
      reference: 'TRIP123',
      orderNumber: 'ORDER123',
      providerStatusCode: '0',
      providerMessage: 'Paiement confirme',
      paymentUrl: null,
      amount: 5000,
      currency: 'CDF',
      paidAt,
    };
    paymentsService.checkPaymentStatus.mockResolvedValue(payment);
    bookingRepository.findOne.mockResolvedValue({ ...booking });

    const result = await service.checkBookingPaymentStatus(
      'passenger-1',
      'ORDER123',
    );

    expect(bookingRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
        paymentReference: 'TRIP123',
        paymentTransactionId: 'payment-1',
        paidAt,
      }),
    );
    expect(result.booking.paymentStatus).toBe(BookingPaymentStatus.SUCCEEDED);
    expect(result.payment.status).toBe(PaymentStatus.SUCCEEDED);
  });

  it('finalizes loyalty when a completed booking receives a late FlexPay confirmation', async () => {
    const paidAt = new Date('2026-06-29T10:00:00.000Z');
    const payment = {
      id: 'payment-1',
      purpose: PaymentPurpose.TRIP_BOOKING,
      relatedEntityType: 'booking',
      relatedEntityId: 'booking-1',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.SUCCEEDED,
      reference: 'TRIP123',
      orderNumber: 'ORDER123',
      providerStatusCode: '0',
      providerMessage: 'Paiement confirme',
      paymentUrl: null,
      amount: 5000,
      currency: 'CDF',
      paidAt,
    };
    paymentsService.checkPaymentStatus.mockResolvedValue(payment);
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentMode: TripPaymentMode.ELECTRONIC,
      paymentStatus: BookingPaymentStatus.INITIATED,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });

    await service.checkBookingPaymentStatus('passenger-1', 'ORDER123');

    expect(walletService.awardLoyaltyForBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'booking-1',
        paymentMode: TripPaymentMode.ELECTRONIC,
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
      }),
      5000,
    );
    expect(
      driverSettlementsService.recordCompletedBookingEarning,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'booking-1',
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
      }),
    );
  });

  it('retries idempotent financial finalization for an already paid completed booking', async () => {
    const payment = {
      id: 'payment-1',
      purpose: PaymentPurpose.TRIP_BOOKING,
      relatedEntityType: 'booking',
      relatedEntityId: 'booking-1',
      method: PaymentMethod.MOBILE_MONEY,
      status: PaymentStatus.SUCCEEDED,
      reference: 'TRIP123',
      orderNumber: 'ORDER123',
      providerStatusCode: '0',
      providerMessage: 'Paiement confirme',
      paymentUrl: null,
      amount: 5000,
      currency: 'CDF',
      paidAt: new Date('2026-06-29T10:00:00.000Z'),
    };
    paymentsService.checkPaymentStatus.mockResolvedValue(payment);
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      status: BookingStatus.COMPLETED,
      droppedOff: true,
      paymentStatus: BookingPaymentStatus.SUCCEEDED,
      paymentTransactionId: payment.id,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });

    await service.checkBookingPaymentStatus('passenger-1', 'ORDER123');

    expect(referralsService.awardBookingReward).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'booking-1',
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
      }),
    );
  });

  it('allows pickup while electronic payment remains pending until arrival', async () => {
    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      paymentStatus: BookingPaymentStatus.PENDING,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });

    const result = await service.confirmPickupByPassenger('booking-1', 'passenger-1');

    expect(result).toEqual(
      expect.objectContaining({
        status: BookingStatus.ACCEPTED,
        pickedUp: true,
        pickedUpConfirmedByPassenger: true,
        paymentStatus: BookingPaymentStatus.PENDING,
      }),
    );
    expect(walletService.payForBooking).not.toHaveBeenCalled();
  });

  it('deducts seats when the driver accepts a pending booking', async () => {
    const trip = {
      id: 'trip-1',
      driverId: 'driver-1',
      status: TripStatus.PENDING,
      totalSeats: 4,
      availableSeats: 4,
    };
    const pendingBooking = {
      id: 'booking-1',
      tripId: 'trip-1',
      passengerId: 'passenger-1',
      numberOfSeats: 2,
      status: BookingStatus.PENDING,
      acceptedAt: null,
      cancelledAt: null,
      rejectionReason: null,
      trip,
    };
    const queryBuilder = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ seats: 0 }),
    };
    const transactionBookingRepository = {
      findOne: jest.fn().mockResolvedValue(pendingBooking),
      save: jest.fn(async (payload) => payload),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    };
    const transactionTripRepository = {
      findOne: jest.fn().mockResolvedValue(trip),
      save: jest.fn(async (payload) => payload),
    };
    const manager = {
      createQueryBuilder: jest.fn().mockReturnValue({
        insert: jest.fn().mockReturnThis(), into: jest.fn().mockReturnThis(),
        values: jest.fn().mockReturnThis(), onConflict: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({}),
      }),
      getRepository: jest.fn((entity) =>
        entity === Booking
          ? transactionBookingRepository
          : transactionTripRepository,
      ),
    };
    bookingRepository.manager = {
      transaction: jest.fn((callback) => callback(manager)),
    };

    bookingRepository.findOne.mockResolvedValue(pendingBooking);
    const result = await service.updateStatus('booking-1', 'driver-1', {
      status: BookingStatus.ACCEPTED,
    });

    expect(result.status).toBe(BookingStatus.ACCEPTED);
    expect(manager.createQueryBuilder().values).toHaveBeenCalledWith(expect.objectContaining({
      eventKey: 'booking-response:booking-1:accepted', userId: 'passenger-1',
      data: expect.objectContaining({ type: 'booking_response', status: 'accepted' }),
    }));
    expect(transactionTripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ availableSeats: 2 }),
    );
    expect(transactionBookingRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: BookingStatus.ACCEPTED,
        acceptedAt: expect.any(Date),
      }),
    );
  });

  it('finalizes a completed prepaid booking with loyalty and driver earning', async () => {
    await (service as any).finalizeCompletedBooking({
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentStatus: BookingPaymentStatus.SUCCEEDED,
      paymentMode: TripPaymentMode.ELECTRONIC,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });

    expect(walletService.awardLoyaltyForBooking).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'booking-1' }),
      5000,
    );
    expect(
      driverSettlementsService.recordCompletedBookingEarning,
    ).toHaveBeenCalledWith(expect.objectContaining({ id: 'booking-1' }));
  });

  it('awards the base token before a cash subsidy settlement failure', async () => {
    driverSettlementsService.recordCompletedBookingEarning.mockRejectedValue(
      new Error('CHK_driver_earnings_payment_mode'),
    );
    await expect((service as any).finalizeCompletedBooking({
      ...booking, status: BookingStatus.COMPLETED, pickedUp: true,
      paymentMode: TripPaymentMode.CASH, paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      trip: { ...booking.trip, driverId: 'driver-1' },
    })).rejects.toThrow('CHK_driver_earnings_payment_mode');
    expect(walletService.awardBaseLoyaltyForBooking).toHaveBeenCalledTimes(1);
    expect(walletService.awardBaseLoyaltyForBooking.mock.invocationCallOrder[0]).toBeLessThan(
      driverSettlementsService.recordCompletedBookingEarning.mock.invocationCallOrder[0],
    );
  });

  it('awards the base token for a completed unpaid electronic ride without releasing earnings or bonus', async () => {
    await (service as any).settlePaymentAfterArrival({
      ...booking, status: BookingStatus.COMPLETED, pickedUp: true,
      trip: { ...booking.trip, driverId: 'driver-1' },
    });
    expect(walletService.awardBaseLoyaltyForBooking).toHaveBeenCalled();
    expect(walletService.awardLoyaltyForBooking).not.toHaveBeenCalled();
    expect(driverSettlementsService.recordCompletedBookingEarning).not.toHaveBeenCalled();
  });

  it('finalizes loyalty after a delayed points payment even when the payment mode was already points', async () => {
    const unpaid = {
      ...booking, status: BookingStatus.COMPLETED, pickedUp: true,
      paymentMode: TripPaymentMode.POINTS,
      trip: { ...booking.trip, driverId: 'driver-1' },
    };
    bookingRepository.findOne.mockResolvedValue(unpaid);
    jest.spyOn(service as any, 'capturePointsPaymentForBooking').mockResolvedValue({
      ...unpaid, paymentStatus: BookingPaymentStatus.SUCCEEDED,
    });
    await service.updatePaymentMode('booking-1', 'passenger-1', TripPaymentMode.POINTS);
    expect(walletService.awardLoyaltyForBooking).toHaveBeenCalledWith(
      expect.objectContaining({ paymentStatus: BookingPaymentStatus.SUCCEEDED }), 5000,
    );
  });
  it('does not overwrite a concurrently successful payment when automatic capture is refused', async () => {
    const unpaid = { ...booking, status: BookingStatus.COMPLETED, paymentMode: TripPaymentMode.POINTS, paymentStatus: BookingPaymentStatus.PENDING };
    const paid = { ...unpaid, paymentStatus: BookingPaymentStatus.SUCCEEDED };
    bookingRepository.findOne.mockResolvedValue(paid);
    jest.spyOn(service as any, 'capturePointsPaymentForBooking').mockRejectedValue(new Error('Passenger confirmation required'));
    jest.spyOn(service as any, 'finalizeCompletedBooking').mockResolvedValue(undefined);
    expect(await (service as any).settlePaymentAfterArrival(unpaid)).toEqual(paid);
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('rejects driver-only dropoff without changing a booking', async () => {
    await expect(service.confirmDropoff('booking-1', 'driver-1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'RIDE_DECLARATION_REQUIRED' }),
    });
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('lets the passenger complete dropoff without waiting for a driver button', async () => {
    const finalizeCompletedBookingSpy = jest
      .spyOn(service as any, 'finalizeCompletedBooking')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverAboutDropoffConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyPassengerAboutDropoffConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    bookingRepository.findOne.mockResolvedValue({
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      trip: {
        ...booking.trip,
        driverId: 'driver-1',
      },
    });

    tripRepository.findOne.mockResolvedValue({ ...booking.trip, status: TripStatus.ACTIVE, availableSeats: 0 });
    const result = await service.confirmDropoffByPassenger(
      'booking-1',
      'passenger-1',
      { paymentMode: TripPaymentMode.CASH },
    );

    expect(tripRepository.update).toHaveBeenCalledWith('trip-1', { availableSeats: 2 });
    expect(result.droppedOffConfirmedByPassenger).toBe(true);
    expect(result.droppedOff).toBe(true);
    expect(result.status).toBe(BookingStatus.COMPLETED);
    expect(finalizeCompletedBookingSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'booking-1' }),
    );
  });

  it('does not let the retired driver endpoint finalize a passenger dropoff', async () => {
    await expect(service.confirmDropoff('booking-1', 'driver-1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'RIDE_DECLARATION_REQUIRED' }),
    });
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('automatically confirms pickup when driver and passenger GPS stay together after moving from pickup', async () => {
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverEmergencyContactsOnPickup')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.302, -4.3],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.30201, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    locationHistoryService.getDriverLocationHistory.mockResolvedValue(
      buildLocationHistory([15.3005, -4.3], [15.30201, -4.3], now),
    );
    locationHistoryService.getPassengerLocationHistory.mockResolvedValue(
      buildLocationHistory([15.3005, -4.3], [15.302, -4.3], now),
    );
    (service as any).automaticBoarding.boardingDetectionConfig = {
      ...(service as any).automaticBoarding.boardingDetectionConfig,
      minimumValidSamples: 3,
      minimumSharedMovementDurationMs: 0,
    };
    const initialRecordedAt = new Date(now.getTime() - 21_000).toISOString();
    boardingCandidates.set('trip-1:driver-1:passenger-1', {
      state: 'BOARDING_CANDIDATE',
      previousState: 'DRIVER_APPROACHING',
      createdAt: initialRecordedAt,
      updatedAt: initialRecordedAt,
      initialDriverLocation: {
        latitude: -4.3,
        longitude: 15.3,
        recordedAt: initialRecordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 0,
        headingDegrees: null,
      },
      initialPassengerLocation: {
        latitude: -4.3,
        longitude: 15.300005,
        recordedAt: initialRecordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 0,
        headingDegrees: null,
      },
      sharedMovementStartedAt: initialRecordedAt,
      separationStartedAt: null,
      confirmedAt: null,
    });
    tripRepository.findOne.mockResolvedValue({ ...autoBooking.trip, availableSeats: 2 });
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({ type: 'driver_near_pickup', bookingId: 'booking-1' }),
      expect.objectContaining({
        type: 'parties_nearby',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
      expect.objectContaining({
        type: 'pickup_confirmed',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        boardingState: 'BOARDING_CONFIRMED',
        confidenceScore: expect.any(Number),
      }),
    ]);
    expect(bookingRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'booking-1' }),
      expect.objectContaining({
        pickedUp: true,
        pickupDetectionMethod: 'automatic_shared_movement',
      }),
    );
    expect(autoBooking.pickedUpConfirmedByPassenger).toBe(false);
  });

  it('emits the automatic pickup only once when a stale evaluation retries the same confirmation', async () => {
    const notifyPassenger = jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    const notifyDriver = jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverEmergencyContactsOnPickup')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    const now = new Date();
    const initialRecordedAt = new Date(now.getTime() - 21_000).toISOString();
    const readyCandidate = {
      state: 'SHARED_MOVEMENT_DETECTED',
      previousState: 'BOARDING_CANDIDATE',
      createdAt: initialRecordedAt,
      updatedAt: initialRecordedAt,
      initialDriverLocation: {
        latitude: -4.3,
        longitude: 15.3,
        recordedAt: initialRecordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 0,
        headingDegrees: 90,
      },
      initialPassengerLocation: {
        latitude: -4.3,
        longitude: 15.300005,
        recordedAt: initialRecordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 0,
        headingDegrees: 90,
      },
      sharedMovementStartedAt: initialRecordedAt,
      separationStartedAt: null,
      confirmedAt: null,
    };
    const samples = [0, 0.001, 0.002].map((longitudeOffset, index) => ({
      longitude: 15.3 + longitudeOffset,
      latitude: -4.3,
      recordedAt: new Date(now.getTime() - (2 - index) * 3_000).toISOString(),
      accuracyMeters: 5,
      speedMetersPerSecond: 12,
      headingDegrees: 90,
    }));
    const passengerSamples = samples.map((sample) => ({
      ...sample,
      longitude: sample.longitude + 0.000005,
    }));
    locationHistoryService.getDriverLocationHistory.mockResolvedValue({
      previous: samples.at(-2),
      current: samples.at(-1),
      samples,
    });
    locationHistoryService.getPassengerLocationHistory.mockResolvedValue({
      previous: passengerSamples.at(-2),
      current: passengerSamples.at(-1),
      samples: passengerSamples,
    });
    (service as any).automaticBoarding.boardingDetectionConfig = {
      ...(service as any).automaticBoarding.boardingDetectionConfig,
      minimumValidSamples: 3,
      minimumSharedMovementDurationMs: 0,
    };

    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.302005, -4.3],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.302, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };

    boardingCandidates.set(
      'trip-1:driver-1:passenger-1',
      structuredClone(readyCandidate),
    );
    bookingRepository.update
      .mockResolvedValueOnce({ affected: 1 })
      .mockResolvedValueOnce({ affected: 0 });

    tripRepository.findOne.mockResolvedValue(autoBooking.trip);
    const firstEvent = await (service as any).tryConfirmAutomaticPickup(
      autoBooking,
    );

    autoBooking.pickedUp = false;
    autoBooking.pickedUpConfirmedByPassenger = false;
    boardingCandidates.set(
      'trip-1:driver-1:passenger-1',
      structuredClone(readyCandidate),
    );
    const retryEvent = await (service as any).tryConfirmAutomaticPickup(
      autoBooking,
    );

    expect(firstEvent).toEqual(
      expect.objectContaining({
        type: 'pickup_confirmed',
        boardingState: 'BOARDING_CONFIRMED',
      }),
    );
    expect(retryEvent).toBeNull();
    expect(bookingRepository.update).toHaveBeenCalledTimes(2);
    expect(notifyPassenger).toHaveBeenCalledTimes(1);
    expect(notifyDriver).toHaveBeenCalledTimes(1);
  });

  it('restores a no-show booking when GPS resumes and proves shared movement during the trip', async () => {
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverEmergencyContactsOnPickup')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);
    const recalculateSeats = jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(0);

    const now = new Date();
    const driverSamples = Array.from({ length: 10 }, (_, index) => ({
      longitude: 15.304 + index * 0.0001,
      latitude: -4.3,
      recordedAt: new Date(now.getTime() - (9 - index) * 3_500).toISOString(),
      accuracyMeters: 5,
      speedMetersPerSecond: 3.2,
      headingDegrees: 90,
    }));
    const passengerSamples = driverSamples.map((sample) => ({
      ...sample,
      longitude: sample.longitude + 0.000005,
    }));
    const noShowBooking = {
      ...booking,
      status: BookingStatus.NO_SHOW,
      paymentMode: TripPaymentMode.ELECTRONIC,
      paymentStatus: BookingPaymentStatus.CANCELLED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      pickedUpAt: null,
      noShowDetectedAt: new Date(now.getTime() - 60_000),
      noShowReason: 'automatic_non_boarding',
      noShowDriverDistanceMeters: 300,
      rejectionReason: 'Passager non embarque detecte automatiquement',
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [passengerSamples.at(-1)!.longitude, -4.3],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: {
          type: 'Point',
          coordinates: [driverSamples.at(-1)!.longitude, -4.3],
        },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    locationHistoryService.getDriverLocationHistory.mockResolvedValue({
      previous: driverSamples.at(-2),
      current: driverSamples.at(-1),
      samples: driverSamples,
    });
    locationHistoryService.getPassengerLocationHistory.mockResolvedValue({
      previous: passengerSamples.at(-2),
      current: passengerSamples.at(-1),
      samples: passengerSamples,
    });
    boardingCandidates.set('trip-1:driver-1:passenger-1', {
      state: 'BOARDING_CANDIDATE',
      previousState: 'DRIVER_APPROACHING',
      createdAt: driverSamples[0].recordedAt,
      updatedAt: driverSamples[0].recordedAt,
      initialDriverLocation: {
        latitude: driverSamples[0].latitude,
        longitude: driverSamples[0].longitude,
        recordedAt: driverSamples[0].recordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 3.2,
        headingDegrees: 90,
      },
      initialPassengerLocation: {
        latitude: passengerSamples[0].latitude,
        longitude: passengerSamples[0].longitude,
        recordedAt: passengerSamples[0].recordedAt,
        accuracyMeters: 5,
        speedMetersPerSecond: 3.2,
        headingDegrees: 90,
      },
      sharedMovementStartedAt: driverSamples[0].recordedAt,
      separationStartedAt: null,
      confirmedAt: null,
      origin: 'in_trip_recovery',
    });
    tripRepository.findOne.mockResolvedValue({ ...noShowBooking.trip, availableSeats: 2 });
    bookingRepository.find.mockResolvedValue([noShowBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'pickup_confirmed',
        bookingId: 'booking-1',
        detectionMethod: 'automatic_shared_movement_late_recovery',
      }),
    ]);
    expect(noShowBooking).toEqual(
      expect.objectContaining({
        status: BookingStatus.ACCEPTED,
        pickedUp: true,
        paymentStatus: BookingPaymentStatus.PENDING,
        rejectionReason: null,
        noShowReason: 'automatic_non_boarding',
      }),
    );
    expect(recalculateSeats).toHaveBeenCalledWith('trip-1');
    expect(walletService.payForBooking).not.toHaveBeenCalled();
  });

  it('serializes automatic progression when REST and Socket.IO trigger it together', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let activeEvaluations = 0;
    let maximumConcurrentEvaluations = 0;
    const unlocked = jest
      .spyOn((service as any).automaticProgress, 'evaluateUnlocked')
      .mockImplementation(async () => {
        activeEvaluations += 1;
        maximumConcurrentEvaluations = Math.max(
          maximumConcurrentEvaluations,
          activeEvaluations,
        );
        if (unlocked.mock.calls.length === 1) {
          await firstGate;
        }
        activeEvaluations -= 1;
        return { tripId: 'trip-1', events: [] };
      });

    const restEvaluation =
      service.evaluateAutomaticRideProgressForTrip('trip-1');
    const socketEvaluation =
      service.evaluateAutomaticRideProgressForTrip('trip-1');
    await Promise.resolve();

    expect(unlocked).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([restEvaluation, socketEvaluation]);

    expect(unlocked).toHaveBeenCalledTimes(2);
    expect(maximumConcurrentEvaluations).toBe(1);
  });

  it('accepts a fresh passenger REST sample after no-show and persists it conditionally', async () => {
    const activeTrip = {
      ...booking.trip,
      status: TripStatus.ACTIVE,
      driverId: 'driver-1',
      departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      arrivalPoint: { type: 'Point', coordinates: [15.4, -4.4] },
    };
    const recoverableBooking = {
      ...booking,
      status: BookingStatus.NO_SHOW,
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: activeTrip,
    };
    jest
      .spyOn(service as any, 'findPassengerTrackingBooking')
      .mockResolvedValue(recoverableBooking);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'checkAndNotifyDestinationProximity')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service, 'evaluateAutomaticRideProgressForTrip')
      .mockResolvedValue({ tripId: 'trip-1', events: [] });

    const recordedAt = new Date().toISOString();
    const result = await service.updatePassengerLocation(
      'passenger-1',
      'booking-1',
      {
        latitude: -4.31,
        longitude: 15.31,
        accuracy: 5,
        speed: 4,
        heading: 90,
        recordedAt,
      },
    );

    expect(bookingRepository.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ride_progress_jobs'),
      ['booking-1', 'passenger-1', 15.31, -4.31, new Date(recordedAt), 'trip-1'],
    );
    expect(locationHistoryService.recordPassengerLocation).toHaveBeenCalled();
    expect(result.coordinates).toEqual([15.31, -4.31]);
  });

  it.each([false, true])('automatically confirms pickup without rewriting an existing payment; prepaid=%s', async prepaid => {
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverEmergencyContactsOnPickup')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    const pickup: [number, number] = [15.3, -4.3];
    const autoBooking = {
      ...booking,
      paymentMode: prepaid ? TripPaymentMode.POINTS : TripPaymentMode.CASH,
      paymentStatus: prepaid ? BookingPaymentStatus.SUCCEEDED : BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      passengerOriginPoint: { type: 'Point', coordinates: pickup },
      passengerCurrentLocation: { type: 'Point', coordinates: pickup },
      passengerLastLocationUpdateAt: new Date(),
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: pickup },
        lastLocationUpdateAt: new Date(),
        departurePoint: { type: 'Point', coordinates: pickup },
      },
    };
    tripRepository.findOne.mockResolvedValue(autoBooking.trip);
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const emittedEvents: Array<{ type: string }> = [];
    const driverSamples: any[] = [];
    const passengerSamples: any[] = [];
    const baseTime = Date.now();
    jest.useFakeTimers({ now: baseTime });

    try {
      for (let sampleIndex = 0; sampleIndex < 12; sampleIndex += 1) {
        const longitudeOffset =
          sampleIndex < 2 ? 0 : (sampleIndex - 1) * 0.0001;
        const driver: [number, number] = [15.3 + longitudeOffset, -4.3];
        const passenger: [number, number] = [
          15.3 + longitudeOffset + 0.000005,
          -4.3,
        ];
        const recordedAt = new Date(baseTime + sampleIndex * 3_000);
        jest.setSystemTime(recordedAt);

        const driverSample = {
          longitude: driver[0],
          latitude: driver[1],
          recordedAt: recordedAt.toISOString(),
          accuracyMeters: 5,
          speedMetersPerSecond: sampleIndex < 2 ? 0 : 3.7,
          headingDegrees: 90,
        };
        const passengerSample = {
          longitude: passenger[0],
          latitude: passenger[1],
          recordedAt: recordedAt.toISOString(),
          accuracyMeters: 5,
          speedMetersPerSecond: sampleIndex < 2 ? 0 : 3.7,
          headingDegrees: 90,
        };
        driverSamples.push(driverSample);
        passengerSamples.push(passengerSample);

        autoBooking.trip.currentLocation = {
          type: 'Point',
          coordinates: driver,
        };
        autoBooking.trip.lastLocationUpdateAt = recordedAt;
        autoBooking.passengerCurrentLocation = {
          type: 'Point',
          coordinates: passenger,
        };
        autoBooking.passengerLastLocationUpdateAt = recordedAt;
        locationHistoryService.getDriverLocationHistory.mockResolvedValue({
          previous: driverSamples.at(-2) ?? null,
          current: driverSample,
          samples: driverSamples.slice(-10),
        });
        locationHistoryService.getPassengerLocationHistory.mockResolvedValue({
          previous: passengerSamples.at(-2) ?? null,
          current: passengerSample,
          samples: passengerSamples.slice(-10),
        });

        const result =
          await service.evaluateAutomaticRideProgressForTrip('trip-1');
        emittedEvents.push(...result.events);
      }
    } finally {
      jest.useRealTimers();
    }

    expect(
      emittedEvents.filter((event) => event.type === 'pickup_confirmed'),
    ).toHaveLength(1);
    expect(autoBooking.pickedUp).toBe(true);
    expect(autoBooking.pickedUpConfirmedByPassenger).toBe(false);
    expect((autoBooking as any).pickupDetectionMethod).toBe(
      'automatic_shared_movement',
    );
    if (prepaid) {
      expect(autoBooking.paymentStatus).toBe(BookingPaymentStatus.SUCCEEDED);
      const pickupWrite = bookingRepository.update.mock.calls.find(([, patch]) => patch.pickedUp === true)?.[1];
      expect(pickupWrite).toBeDefined();
      expect(pickupWrite).not.toHaveProperty('paymentStatus');
    }
  });

  it('does not automatically confirm pickup when the driver leaves pickup without a fresh passenger location', async () => {
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifyDriverEmergencyContactsOnPickup')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticPickupConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      driverPickupArrivedAt: new Date(now.getTime() - 60 * 1000),
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.302, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({ type: 'driver_near_pickup', bookingId: 'booking-1' }),
    ]);
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('emits a pickup arrival event when the driver reaches the passenger pickup point', async () => {
    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3001, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_pickup',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
        expiresAt: expect.any(String),
        pickupWaitSeconds: 600,
      }),
    ]);
    expect(bookingRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: autoBooking.id, status: BookingStatus.ACCEPTED }),
      {
        driverPickupArrivedAt: expect.any(Date),
      },
    );
  });

  it.each([250, 300, 301])('checks driver-near-pickup at %i meters with a 300m inclusive threshold', async (distance) => {
    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.30135, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    bookingRepository.find.mockResolvedValue([autoBooking]);

    jest.spyOn((service as any).awareness, 'calculatePointDistanceMeters').mockReturnValue(distance);
    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual(distance <= 300 ? [
      expect.objectContaining({
        type: 'driver_near_pickup',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        distanceMeters: distance,
        detectedAt: expect.any(String),
      }),
    ] : []);
    expect(bookingRepository.save).not.toHaveBeenCalled();
  });

  it('automatically closes an unboarded booking after wait and driver departure', async () => {
    const now = new Date();
    const noShowBooking = {
      ...booking,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      droppedOff: false,
      passenger: { id: 'passenger-1', fcmToken: 'passenger-fcm-token' },
      driverPickupArrivedAt: new Date(now.getTime() - 11 * 60 * 1000),
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.302, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    bookingRepository.find.mockResolvedValue([noShowBooking]);
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(1);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);
    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'passenger_no_show',
          bookingId: 'booking-1',
          tripId: 'trip-1',
          noShowReason: 'automatic_non_boarding',
        }),
      ]),
    );
    expect(noShowBooking).toEqual(
      expect.objectContaining({
        status: BookingStatus.NO_SHOW,
        paymentStatus: BookingPaymentStatus.CANCELLED,
        noShowDetectedAt: expect.any(Date),
        noShowDriverDistanceMeters: expect.any(Number),
      }),
    );
    expect(notificationService.sendNotification).toHaveBeenCalledTimes(1);
    expect(notificationService.sendNotification).toHaveBeenCalledWith(
      'passenger-fcm-token',
      'Le conducteur est déjà parti',
      expect.stringContaining("votre prise en charge n'a pas été détectée"),
      expect.objectContaining({
        type: 'passenger_no_show',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        role: 'passenger',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
        keepLocationActive: true,
      }),
      'passenger-1',
    );
    expect(walletService.payForBooking).not.toHaveBeenCalled();
    expect(walletService.awardLoyaltyForBooking).not.toHaveBeenCalled();
    expect(
      driverSettlementsService.recordCompletedBookingEarning,
    ).not.toHaveBeenCalled();
  });

  it('does not mark no-show when a fresh passenger position still follows the driver', async () => {
    const now = new Date();
    const protectedBooking = {
      ...booking,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      droppedOff: false,
      driverPickupArrivedAt: new Date(now.getTime() - 11 * 60 * 1000),
      passengerOriginPoint: { type: 'Point', coordinates: [15.3, -4.3] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.30201, -4.3],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.302, -4.3] },
        lastLocationUpdateAt: now,
        departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      },
    };
    bookingRepository.find.mockResolvedValue([protectedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'passenger_no_show' }),
      ]),
    );
    expect(protectedBooking.status).toBe(BookingStatus.ACCEPTED);
  });

  it('emits a passenger destination warning before the direct dropoff zone', async () => {
    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      passengerDestinationApproachNotifiedAt: null,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3103, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      },
    };
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'passenger_near_destination',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
    ]);
    expect(bookingRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: autoBooking.id, status: BookingStatus.ACCEPTED }),
      {
        passengerDestinationApproachNotifiedAt: expect.any(Date),
      },
    );
    expect(autoBooking.trip.status).toBe(TripStatus.ACTIVE);
  });

  it.each([false, true])('automatically completes dropoff after boarding, including a sampled crossing=%s', async crossing => {
    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      passengerDestinationApproachNotifiedAt: now,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.31005, -4.31],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.31005, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: now,
        destinationReachedAt: null,
      },
    };
    if (crossing) {
      autoBooking.trip.currentLocation.coordinates = [15.3105, -4.31];
      const history = buildLocationHistory([15.3095, -4.31], [15.3105, -4.31], now);
      history.previous.recordedAt = new Date(now.getTime() - 8000).toISOString();
      locationHistoryService.getDriverLocationHistory.mockResolvedValue(history);
    }
    tripRepository.findOne.mockResolvedValue({ ...autoBooking.trip, availableSeats: 0 });
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'dropoff_confirmed',
          bookingId: 'booking-1',
          detectionMethod: crossing ? 'automatic_driver_destination_passage' : 'automatic_driver_destination',
        }),
        expect.objectContaining({
          type: 'driver_arrived_destination',
          tripId: 'trip-1',
        }),
      ]),
    );
    expect(
      driverSettlementsService.notifyDriverTripRevenue,
    ).toHaveBeenCalledWith('driver-1', 'trip-1');
    expect(walletService.awardLoyaltyForCompletedTrip).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'trip-1', status: TripStatus.COMPLETED }),
    );
    expect(walletService.awardBaseLoyaltyForBooking).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'booking-1', status: BookingStatus.COMPLETED, paymentMode: TripPaymentMode.CASH }),
    );
    expect(bookingRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        droppedOff: true,
        status: BookingStatus.COMPLETED,
        dropoffDetectionMethod: crossing ? 'automatic_driver_destination_passage' : 'automatic_driver_destination',
      }),
    );
  });

  it('automatically completes dropoff and the trip after the driver continues past the passenger destination', async () => {
    const finalizeCompletedBookingSpy = jest
      .spyOn(service as any, 'finalizeCompletedBooking')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'notifySelectedEmergencyContacts')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticDropoffConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyDriverAboutAutomaticDropoffConfirmation')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);

    const now = new Date();
    const autoBooking = {
      ...booking,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: false,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      passengerDestinationApproachNotifiedAt: now,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.31, -4.31],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.31065, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: now,
        destinationReachedAt: now,
      },
    };
    locationHistoryService.getDriverLocationHistory.mockResolvedValue(
      buildLocationHistory([15.31005, -4.31], [15.31065, -4.31], now),
    );
    locationHistoryService.getPassengerLocationHistory.mockResolvedValue(
      buildLocationHistory([15.31, -4.31], [15.31, -4.31], now),
    );
    tripRepository.findOne.mockResolvedValue({ ...autoBooking.trip, availableSeats: 0 });
    bookingRepository.find.mockResolvedValue([autoBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'dropoff_confirmed',
        bookingId: 'booking-1',
        tripId: 'trip-1',
        passengerId: 'passenger-1',
        detectionMethod: 'automatic_passenger_separation',
      }),
      expect.objectContaining({
        type: 'driver_arrived_destination',
        tripId: 'trip-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
    ]);
    expect(bookingRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        droppedOff: true,
        passengerDestinationApproachNotifiedAt: expect.any(Date),
        dropoffDetectionMethod: 'automatic_passenger_separation',
        status: BookingStatus.COMPLETED,
      }),
    );
    expect(finalizeCompletedBookingSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'booking-1' }),
    );
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TripStatus.COMPLETED,
        completedAt: expect.any(Date),
        destinationApproachNotifiedAt: expect.any(Date),
        destinationReachedAt: expect.any(Date),
      }),
    );
  });

  it('completes the trip when the driver is within 25 meters of the destination', async () => {
    const now = new Date();
    const completedBooking = {
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: true,
      droppedOffConfirmedByPassenger: true,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.3101, -4.31],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.31015, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: null,
        destinationReachedAt: null,
      },
    };
    bookingRepository.find.mockResolvedValue([completedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_destination',
        tripId: 'trip-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
    ]);
    expect(bookingRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TripStatus.COMPLETED,
        destinationApproachNotifiedAt: expect.any(Date),
        destinationReachedAt: expect.any(Date),
        completedAt: expect.any(Date),
      }),
    );
  });

  it('does not complete the trip after approach if the final destination was not reached', async () => {
    const now = new Date();
    const approachNotifiedAt = new Date(now.getTime() - 5 * 60 * 1000 - 1000);
    const completedBooking = {
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: true,
      droppedOffConfirmedByPassenger: true,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3103, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: approachNotifiedAt,
        destinationReachedAt: null,
      },
    };
    bookingRepository.find.mockResolvedValue([completedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([]);
    expect(bookingRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('automatically completes the trip when reaching the final destination', async () => {
    const now = new Date();
    const completedBooking = {
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: true,
      droppedOffConfirmedByPassenger: true,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.31005, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: null,
        destinationReachedAt: null,
      },
    };
    bookingRepository.find.mockResolvedValue([completedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_destination',
        tripId: 'trip-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
    ]);
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TripStatus.COMPLETED,
        completedAt: expect.any(Date),
      }),
    );
  });

  it('automatically completes the trip after the final destination zone is passed', async () => {
    const now = new Date();
    const completedBooking = {
      ...booking,
      status: BookingStatus.COMPLETED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: true,
      droppedOffConfirmedByPassenger: true,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3104, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
        destinationApproachNotifiedAt: now,
        destinationReachedAt: now,
      },
    };
    bookingRepository.find.mockResolvedValue([completedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_destination',
        tripId: 'trip-1',
        distanceMeters: expect.any(Number),
        detectedAt: expect.any(String),
      }),
    ]);
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TripStatus.COMPLETED,
        completedAt: expect.any(Date),
      }),
    );
  });

  it('keeps a boarded booking open when the final trip destination is not the passenger destination', async () => {
    const now = new Date();
    const unfinishedBooking = {
      ...booking,
      status: BookingStatus.ACCEPTED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      pickedUp: true,
      pickedUpConfirmedByPassenger: true,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.2, -4.2] },
      passengerCurrentLocation: {
        type: 'Point',
        coordinates: [15.2, -4.2],
      },
      passengerLastLocationUpdateAt: now,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3101, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      },
    };
    bookingRepository.find.mockResolvedValue([unfinishedBooking]);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    // The old assertion settled this passenger more than 10 km away from
    // their destination. Arrival of the trip alone is not dropoff evidence.
    expect(result.events).toEqual([]);
    expect(bookingRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
    expect(unfinishedBooking).toMatchObject({ status: BookingStatus.ACCEPTED, droppedOff: false });
  });

  it.each([0, 1])('keeps the automatic dropoff effect chain behind the successful write (affected=%s)', async (affected) => {
    const order: string[] = [];
    const arrival = { type: 'Point' as const, coordinates: [15.3, -4.3] };
    const current = { ...booking, pickedUp: true, droppedOff: false,
      passengerDestinationPoint: arrival, passengerCurrentLocation: arrival,
      passengerLastLocationUpdateAt: new Date(),
      trip: { ...booking.trip, status: TripStatus.ACTIVE, arrivalPoint: arrival, currentLocation: arrival, lastLocationUpdateAt: new Date() },
    } as Booking;
    tripRepository.findOne.mockResolvedValue({ ...current.trip, status: TripStatus.ACTIVE, availableSeats: 0 });
    const settled = { ...current, status: BookingStatus.COMPLETED, droppedOff: true };
    bookingRepository.update.mockImplementation(async () => {
      order.push('write');
      return { affected };
    });
    jest.spyOn(service as any, 'settlePaymentAfterArrival').mockImplementation(async () => {
      order.push('settlement');
      return settled;
    });
    const steps = [
      'touchTripInteraction', 'notifySelectedEmergencyContacts',
      'notifyPassengerAboutAutomaticDropoffConfirmation',
      'notifyDriverAboutAutomaticDropoffConfirmation', 'invalidateBookingCaches',
    ];
    const effects = steps.map(name => jest.spyOn(name.includes('AboutAutomatic') ? (service as any).rideNotifications : service as any, name).mockImplementation(async () => {
      order.push(name);
    }));
    const result = await (service as any).completeAutomaticDropoff(current, new Date(), 'automatic_trip_destination');
    expect(order).toEqual(affected === 1 ? ['write', 'settlement', ...steps] : ['write']);
    if (affected === 1) {
      expect(result).toMatchObject({ type: 'dropoff_confirmed', bookingId: current.id });
      expect(effects[0]).toHaveBeenCalledWith(settled.tripId);
      expect(effects[1]).toHaveBeenCalledWith(settled, 'dropoff');
      for (const effect of effects.slice(2)) expect(effect).toHaveBeenCalledWith(settled);
    } else {
      expect(result).toBeNull();
      expect(current.droppedOff).toBe(false);
    }
  });

  it('closes an unboarded booking as uncertain without payment at final destination', async () => {
    const now = new Date();
    const uncertainBooking = {
      ...booking,
      status: BookingStatus.ACCEPTED,
      paymentMode: TripPaymentMode.ELECTRONIC,
      paymentStatus: BookingPaymentStatus.PENDING,
      pickedUp: false,
      pickedUpConfirmedByPassenger: false,
      pickedUpAt: null,
      droppedOff: false,
      droppedOffConfirmedByPassenger: false,
      driverPickupArrivedAt: null,
      passengerOriginPoint: { type: 'Point', coordinates: [15.2, -4.2] },
      passengerCurrentLocation: null,
      passengerLastLocationUpdateAt: null,
      trip: {
        ...booking.trip,
        id: 'trip-1',
        status: TripStatus.ACTIVE,
        driverId: 'driver-1',
        currentLocation: { type: 'Point', coordinates: [15.3101, -4.31] },
        lastLocationUpdateAt: now,
        arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
      },
    };
    bookingRepository.find.mockResolvedValue([uncertainBooking]);
    jest
      .spyOn(service as any, 'recalculateAvailableSeatsForTrip')
      .mockResolvedValue(2);
    jest
      .spyOn(service as any, 'touchTripInteraction')
      .mockResolvedValue(undefined);
    jest
      .spyOn((service as any).rideNotifications, 'notifyPassengerAboutAutomaticBoardingUncertain')
      .mockResolvedValue(undefined);

    const result = await service.evaluateAutomaticRideProgressForTrip('trip-1');

    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'passenger_boarding_uncertain',
          bookingId: 'booking-1',
          boardingUncertainReason:
            'trip_destination_reached_without_boarding_evidence',
        }),
        expect.objectContaining({
          type: 'driver_arrived_destination',
          tripId: 'trip-1',
        }),
      ]),
    );
    expect(uncertainBooking).toEqual(
      expect.objectContaining({
        status: BookingStatus.BOARDING_UNCERTAIN,
        paymentStatus: BookingPaymentStatus.CANCELLED,
        boardingUncertainDetectedAt: expect.any(Date),
        boardingUncertainReason:
          'trip_destination_reached_without_boarding_evidence',
      }),
    );
    expect(walletService.payForBooking).not.toHaveBeenCalled();
    expect(walletService.awardLoyaltyForBooking).not.toHaveBeenCalled();
    expect(
      driverSettlementsService.recordCompletedBookingEarning,
    ).not.toHaveBeenCalled();
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: TripStatus.COMPLETED,
        completedAt: expect.any(Date),
      }),
    );
  });
});
