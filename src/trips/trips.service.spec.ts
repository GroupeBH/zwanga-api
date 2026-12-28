import { BadRequestException, ConflictException } from '@nestjs/common';
import * as tripDetailWrites from './save-trip-details-update';
import { TripsService } from './trips.service';
import { User, UserRole } from '../users/entities/user.entity';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { Trip, TripStatus } from './entities/trip.entity';
import { BookingStatus } from '../bookings/entities/booking.entity';
import { VehicleType } from '../vehicles/entities/vehicle.entity';

describe('TripsService daily trip publication quota', () => {
  let service: any;
  let tripRepository: {
    query: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    findOne: jest.Mock;
    createQueryBuilder: jest.Mock;
    manager?: any;
  };
  let userRepository: { findOne: jest.Mock; save: jest.Mock; manager: any };
  let vehicleRepository: { findOne: jest.Mock };
  let subscriptionsService: { getPremiumOverview: jest.Mock };
  let cacheService: { del: jest.Mock };
  let notificationService: { sendNotificationToUser: jest.Mock };
  let driverSettlementsService: { notifyDriverTripRevenue: jest.Mock };

  const baseCreateTripDto = {
    departureLocation: 'Gombe',
    departureCoordinates: [15.2663, -4.325] as [number, number],
    arrivalLocation: 'Limete',
    arrivalCoordinates: [15.3222, -4.4419] as [number, number],
    departureDate: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    totalSeats: 3,
    pricePerSeat: 2500,
  };

  beforeEach(() => {
    tripRepository = {
      query: jest.fn().mockResolvedValue([{ tripId: 'trip-1' }]),
      create: jest.fn((payload) => payload),
      save: jest.fn().mockResolvedValue({ id: 'trip-1' }),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn(),
      createQueryBuilder: jest.fn(),
    };
    userRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'driver-1',
        role: UserRole.DRIVER,
        isDriver: true,
        isActive: true,
        profilePicture: 'profiles/driver-photo.jpg',
        hasPublishedTrip: true,
      }),
      save: jest.fn(),
      manager: { getRepository: () => ({
        findOne: jest.fn().mockResolvedValue({ status: 'approved' }),
        exists: jest.fn().mockResolvedValue(true),
      }) },
    };
    vehicleRepository = {
      findOne: jest.fn(),
    };
    tripRepository.manager = { transaction: jest.fn(async (_isolation, work) => work({
      query: jest.fn().mockResolvedValue([{ busy: false }]),
      getRepository: (entity) => entity === User ? userRepository : entity === KycDocument ? {
        findOne: jest.fn().mockResolvedValue({ status: 'approved' }),
      } : {
        save: async (trips) => [await tripRepository.save(trips)],
      },
    })) };
    subscriptionsService = {
      getPremiumOverview: jest.fn(),
    };
    cacheService = {
      del: jest.fn().mockResolvedValue(undefined),
    };
    notificationService = {
      sendNotificationToUser: jest.fn().mockResolvedValue(true),
    };
    driverSettlementsService = {
      notifyDriverTripRevenue: jest.fn().mockResolvedValue(null),
    };

    service = new TripsService(
      tripRepository as any,
      {} as any,
      {} as any,
      userRepository as any,
      vehicleRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      cacheService as any,
      {} as any,
      notificationService as any,
      {} as any,
      {} as any,
      subscriptionsService as any,
      {} as any,
      { recordDriverLocation: jest.fn().mockResolvedValue(undefined) } as any,
      {} as any,
      driverSettlementsService as any,
      { awardLoyaltyForCompletedTrip: jest.fn().mockResolvedValue(null) } as any,
    );

    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'trip-1' });
    // This suite covers service validation/notifications; database locking is
    // exercised by save-trip-details-update.spec and the real PostgreSQL suite.
    jest.spyOn(tripDetailWrites, 'saveTripDetailsUpdate').mockImplementation(
      async (_repository, _before, edited) => { await tripRepository.save(edited); return edited; },
    );
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes the pre-edit snapshot to the schedule guard and emits nothing on conflict', async () => {
    const departureDate = new Date('2030-01-01T08:00:00Z');
    const trip = { id: 'trip-1', driverId: 'driver-1', tripRequestId: null,
      status: TripStatus.PENDING, bookings: [], departureDate };
    tripRepository.findOne.mockResolvedValue(trip);
    jest.mocked(tripDetailWrites.saveTripDetailsUpdate).mockRejectedValueOnce(
      new ConflictException({ code: 'DRIVER_SCHEDULE_CONFLICT' }),
    );
    await expect(service.update(trip.id, trip.driverId, { departureDate: '2030-01-01T12:00:00Z' }))
      .rejects.toMatchObject({ response: { code: 'DRIVER_SCHEDULE_CONFLICT' } });
    expect(tripDetailWrites.saveTripDetailsUpdate).toHaveBeenCalledWith(tripRepository,
      expect.objectContaining({ departureDate }),
      expect.objectContaining({ departureDate: new Date('2030-01-01T12:00:00Z') }));
    expect(tripRepository.save).not.toHaveBeenCalled();
    expect(cacheService.del).not.toHaveBeenCalled();
    expect(notificationService.sendNotificationToUser).not.toHaveBeenCalled();
  });

  function mockPublishedTodayCount(count: number) {
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(count),
    };

    tripRepository.createQueryBuilder.mockReturnValue(queryBuilder);
    return queryBuilder;
  }

  it.each([
    { pricePerSeat: 3500 },
    { pricePerSeat: 0 },
    { isFree: true },
    { pricePerSeat: 2000, isFree: true },
    { pricePerSeat: null },
    { pricePerSeat: 3500, status: TripStatus.ACTIVE },
  ])('rejects a linked-trip price change before any write: %j', async (payload) => {
    const trip = { id: 'trip-1', driverId: 'driver-1', tripRequestId: 'request-1',
      pricePerSeat: '2000.00', isFree: false, status: TripStatus.PENDING };
    tripRepository.findOne.mockResolvedValue(trip);
    const startTrip = jest.spyOn(service, 'startTrip');

    await expect(service.update(trip.id, trip.driverId, payload)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TRIP_REQUEST_PRICE_LOCKED' }),
    });
    expect(startTrip).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.update).not.toHaveBeenCalled();
    expect(trip.pricePerSeat).toBe('2000.00');
  });

  it.each([undefined, 2000])('allows other linked-trip edits with the same or omitted price: %s', async (pricePerSeat) => {
    const trip = { id: 'trip-1', driverId: 'driver-1', tripRequestId: 'request-1',
      pricePerSeat: '2000.00', isFree: false, status: TripStatus.PENDING, bookings: [] };
    tripRepository.findOne.mockResolvedValue(trip);

    await service.update(trip.id, trip.driverId, { description: 'Point de rendez-vous confirmé',
      ...(pricePerSeat !== undefined ? { pricePerSeat, isFree: false } : {}) });

    expect(Number(trip.pricePerSeat)).toBe(2000);
    expect(tripRepository.save).toHaveBeenCalledWith(expect.objectContaining({ description: 'Point de rendez-vous confirmé' }));
  });

  it('keeps ordinary published-trip pricing editable', async () => {
    const trip = { id: 'trip-1', driverId: 'driver-1', tripRequestId: null,
      pricePerSeat: 2000, isFree: false, status: TripStatus.PENDING, bookings: [] };
    tripRepository.findOne.mockResolvedValue(trip);
    await service.update(trip.id, trip.driverId, { pricePerSeat: 3500 });
    expect(trip.pricePerSeat).toBe(3500);
    expect(tripRepository.save).toHaveBeenCalledWith(trip);
  });

  it('blocks trip detail changes while an accepted passenger is on board', async () => {
    const trip = {
      id: 'trip-1',
      driverId: 'driver-1',
      tripRequestId: null,
      status: TripStatus.ACTIVE,
      bookings: [
        {
          id: 'booking-on-board',
          passengerId: 'passenger-1',
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          droppedOff: false,
        },
      ],
    };
    tripRepository.findOne.mockResolvedValue(trip);

    await expect(
      service.update(trip.id, trip.driverId, {
        description: 'Nouvelle description',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TRIP_UPDATE_BLOCKED_PASSENGER_ON_BOARD',
      }),
    });

    expect(tripRepository.save).not.toHaveBeenCalled();
    expect(cacheService.del).not.toHaveBeenCalled();
    expect(notificationService.sendNotificationToUser).not.toHaveBeenCalled();
  });

  it('notifies only passengers with an accepted booking when trip details change', async () => {
    const trip = {
      id: 'trip-1',
      driverId: 'driver-1',
      tripRequestId: null,
      departureLocation: 'Gombe',
      departureReference: null,
      departurePoint: { type: 'Point', coordinates: [15.2663, -4.325] },
      arrivalLocation: 'Limete',
      arrivalReference: null,
      arrivalPoint: { type: 'Point', coordinates: [15.3222, -4.4419] },
      departureDate: new Date('2026-09-22T08:00:00.000Z'),
      totalSeats: 3,
      availableSeats: 1,
      pricePerSeat: 2000,
      isFree: false,
      requiresPassengerKyc: false,
      description: 'Rendez-vous initial',
      vehicleId: null,
      vehicle: null,
      status: TripStatus.PENDING,
      bookings: [
        {
          id: 'booking-accepted',
          passengerId: 'passenger-accepted',
          status: BookingStatus.ACCEPTED,
        },
        {
          id: 'booking-pending',
          passengerId: 'passenger-pending',
          status: BookingStatus.PENDING,
        },
      ],
    };
    tripRepository.findOne.mockResolvedValue(trip);

    await service.update(trip.id, trip.driverId, {
      departureDate: '2026-09-22T09:00:00.000Z',
      description: 'Nouveau point de rendez-vous',
    });

    expect(notificationService.sendNotificationToUser).toHaveBeenCalledTimes(1);
    expect(notificationService.sendNotificationToUser).toHaveBeenCalledWith(
      'passenger-accepted',
      '🚗 Votre trajet a été modifié',
      expect.stringMatching(/date ou heure de départ.*description/),
      expect.objectContaining({
        type: 'trip_updated',
        role: 'passenger',
        tripId: 'trip-1',
        bookingId: 'booking-accepted',
        changedFields: expect.stringContaining('departureDate'),
      }),
    );
  });

  it('does not notify accepted passengers when submitted values are unchanged', async () => {
    const trip = {
      id: 'trip-1',
      driverId: 'driver-1',
      tripRequestId: null,
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDate: new Date('2026-09-22T08:00:00.000Z'),
      totalSeats: 3,
      availableSeats: 1,
      pricePerSeat: 2000,
      isFree: false,
      requiresPassengerKyc: false,
      description: 'Rendez-vous initial',
      vehicleId: null,
      vehicle: null,
      status: TripStatus.PENDING,
      bookings: [
        {
          id: 'booking-accepted',
          passengerId: 'passenger-accepted',
          status: BookingStatus.ACCEPTED,
        },
      ],
    };
    tripRepository.findOne.mockResolvedValue(trip);

    await service.update(trip.id, trip.driverId, {
      departureDate: '2026-09-22T08:00:00.000Z',
      pricePerSeat: 2000,
      description: 'Rendez-vous initial',
    });

    expect(notificationService.sendNotificationToUser).not.toHaveBeenCalled();
  });

  it('keeps the trip update successful when a passenger notification fails', async () => {
    notificationService.sendNotificationToUser.mockRejectedValueOnce(
      new Error('Push provider unavailable'),
    );
    const trip = {
      id: 'trip-1',
      driverId: 'driver-1',
      tripRequestId: null,
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDate: new Date('2026-09-22T08:00:00.000Z'),
      totalSeats: 3,
      availableSeats: 1,
      pricePerSeat: 2000,
      isFree: false,
      requiresPassengerKyc: false,
      description: 'Rendez-vous initial',
      vehicleId: null,
      vehicle: null,
      status: TripStatus.PENDING,
      bookings: [
        {
          id: 'booking-accepted',
          passengerId: 'passenger-accepted',
          status: BookingStatus.ACCEPTED,
        },
      ],
    };
    tripRepository.findOne.mockResolvedValue(trip);

    await expect(
      service.update(trip.id, trip.driverId, {
        description: 'Nouveau point de rendez-vous',
      }),
    ).resolves.toEqual({ id: 'trip-1' });
    expect(tripRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Nouveau point de rendez-vous',
      }),
    );
  });

  it('persists driver samples with a timestamp compare-and-set shared by REST and Socket.IO', async () => {
    const activeTrip = {
      id: 'trip-1',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      currentLocation: null,
      lastLocationUpdateAt: null,
      departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
      arrivalPoint: { type: 'Point', coordinates: [15.4, -4.4] },
    };
    tripRepository.query.mockResolvedValueOnce([activeTrip]);
    const recordedAt = new Date().toISOString();

    const result = await service.updateDriverLocation(
      'driver-1',
      'trip-1',
      [15.31, -4.31],
      { recordedAt, accuracyMeters: 5 },
    );

    expect(tripRepository.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ride_progress_jobs'),
      ['trip-1', 'driver-1', 15.31, -4.31, new Date(recordedAt)],
    );
    expect(tripRepository.save).not.toHaveBeenCalled();
    expect(tripRepository.query).toHaveBeenCalledWith(expect.stringContaining('FROM trips t WHERE t.id = ANY($1::uuid[])'), [['trip-1']]);
    expect(result).toEqual(
      expect.objectContaining({
        tripId: 'trip-1',
        coordinates: [15.31, -4.31],
        updatedAt: new Date(recordedAt),
      }),
    );
  });

  it('blocks a non-subscribed driver after five trips in the current day', async () => {
    subscriptionsService.getPremiumOverview.mockResolvedValue({
      isActive: false,
    });
    mockPublishedTodayCount(5);

    await expect(
      service.create('driver-1', baseCreateTripDto),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('does not apply the free daily quota to subscribed drivers', async () => {
    subscriptionsService.getPremiumOverview.mockResolvedValue({
      isActive: true,
    });

    await expect(
      service.create('driver-1', baseCreateTripDto),
    ).resolves.toEqual({ id: 'trip-1' });

    expect(tripRepository.createQueryBuilder).not.toHaveBeenCalled();
    expect(tripRepository.save).toHaveBeenCalledTimes(1);
  });

  it('rejects a second public publication without a photo before quota or geocoding work', async () => {
    const driver = await userRepository.findOne();
    driver.profilePicture = '';
    await expect(service.create('driver-1', baseCreateTripDto)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DRIVER_PROFILE_PHOTO_REQUIRED' }),
    });
    expect(subscriptionsService.getPremiumOverview).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('keeps private request acceptance available without a photo and without consuming a publication', async () => {
    const driver = await userRepository.findOne();
    driver.profilePicture = '';
    subscriptionsService.getPremiumOverview.mockResolvedValue({ isActive: true });
    await expect(service.create('driver-1', baseCreateTripDto, { isPrivate: true, tripRequestId: 'request' }))
      .resolves.toEqual({ id: 'trip-1' });
    expect(tripRepository.manager.transaction).not.toHaveBeenCalled();
    expect(tripRepository.save).toHaveBeenCalledWith(expect.objectContaining({ isPrivate: true, tripRequestId: 'request' }));
  });

  it('requires a photo before saving a new recurring schedule', async () => {
    jest.spyOn(service, 'resolvePublishingContext').mockResolvedValue({
      user: { profilePicture: '', hasPublishedTrip: false }, vehicle: { id: 'vehicle' },
    });
    service.recurringTripTemplateRepository = { save: jest.fn() };
    await expect(service.createRecurring('driver-1', baseCreateTripDto)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DRIVER_PROFILE_PHOTO_REQUIRED' }),
    });
    expect(service.recurringTripTemplateRepository.save).not.toHaveBeenCalled();
  });

  it('also checks the driver photo when a passenger makes a private request trip public', async () => {
    const driver = await userRepository.findOne();
    Object.assign(driver, { profilePicture: '', status: 'active', vehicles: [{ isActive: true }] });
    tripRepository.findOne.mockResolvedValue({ id: 'trip-1', driverId: driver.id, isPrivate: true, tripRequestId: 'request' });
    service.tripRequestRepository = { findOne: jest.fn().mockResolvedValue({ passengerId: 'passenger' }) };
    service.kycDocumentRepository = { findOne: jest.fn().mockResolvedValue({ status: 'approved' }) };
    await expect(service.makeTripPublic('trip-1', 'passenger')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DRIVER_PROFILE_PHOTO_REQUIRED' }),
    });
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it.each([
    [VehicleType.MOTORCYCLE_TWO_WHEELS, 2],
    [VehicleType.MOTORCYCLE_THREE_WHEELS, 3],
  ])('limits %s trips to %i places', async (type, maxSeats) => {
    vehicleRepository.findOne.mockResolvedValue({
      id: 'vehicle-1',
      ownerId: 'driver-1',
      type,
      isActive: true,
    });

    await expect(
      service.create('driver-1', {
        ...baseCreateTripDto,
        vehicleId: 'vehicle-1',
        totalSeats: maxSeats + 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('allows three places on a three-wheel motorcycle', async () => {
    subscriptionsService.getPremiumOverview.mockResolvedValue({
      isActive: true,
    });
    vehicleRepository.findOne.mockResolvedValue({
      id: 'vehicle-1',
      ownerId: 'driver-1',
      type: VehicleType.MOTORCYCLE_THREE_WHEELS,
      isActive: true,
    });

    await expect(
      service.create('driver-1', {
        ...baseCreateTripDto,
        vehicleId: 'vehicle-1',
        totalSeats: 3,
      }),
    ).resolves.toEqual({ id: 'trip-1' });
  });

  it('caps recurring trip batches to the remaining free daily quota', async () => {
    subscriptionsService.getPremiumOverview.mockResolvedValue({
      isActive: false,
    });
    mockPublishedTodayCount(3);

    const tripsToCreate = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const result = await service.applyDailyTripPublicationQuota(
      'driver-1',
      tripsToCreate,
    );

    expect(result).toEqual([{ id: '1' }, { id: '2' }]);
  });
});

describe('TripsService trip deletion rules', () => {
  let service: any;
  let tripRepository: {
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
    manager?: any;
  };
  let bookingRepository: { update: jest.Mock; delete: jest.Mock };
  let cacheService: { del: jest.Mock };

  beforeEach(() => {
    tripRepository = {
      findOne: jest.fn(),
      save: jest.fn().mockImplementation(async (trip) => trip),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    bookingRepository = {
      update: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    cacheService = {
      del: jest.fn().mockResolvedValue(undefined),
    };
    const bookingQuery = {
      select: jest.fn().mockReturnThis(), where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(), orderBy: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      getMany: jest.fn(async () => (await tripRepository.findOne({}))?.bookings ?? []),
    };
    tripRepository.manager = { transaction: jest.fn(async (_isolation, work) => work({
      query: jest.fn().mockResolvedValue([{ blocked: false }]),
      getRepository: (entity) => entity === Trip ? tripRepository : { createQueryBuilder: () => bookingQuery },
    })) };
    service = new TripsService(
      tripRepository as any,
      {} as any,
      bookingRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      cacheService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { recordDriverLocation: jest.fn().mockResolvedValue(undefined) } as any,
      {} as any,
      { notifyDriverTripRevenue: jest.fn().mockResolvedValue(null) } as any,
      { awardLoyaltyForCompletedTrip: jest.fn().mockResolvedValue(null) } as any,
    );
  });

  it('blocks deletion of a trip linked to a passenger request', async () => {
    const trip = {
      id: 'trip-1',
      tripRequestId: 'request-1',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      departureDate: new Date(Date.now() + 60 * 60 * 1000),
      bookings: [
        {
          id: 'booking-pending',
          status: BookingStatus.PENDING,
          pickedUp: false,
          pickedUpConfirmedByPassenger: false,
          droppedOff: false,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(service.remove('trip-1', 'driver-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('pauses a linked trip without reopening or cancelling the request', async () => {
    const trip = {
      id: 'trip-request-active',
      tripRequestId: 'request-2',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      availableSeats: 1,
      bookings: [],
      driver: { id: 'driver-1' },
    };
    tripRepository.findOne.mockResolvedValue(trip);
    jest.spyOn(service, 'findOne').mockResolvedValue({
      id: trip.id,
      status: TripStatus.PENDING,
    });

    await expect(service.pauseTrip(trip.id, trip.driverId)).resolves.toEqual(
      expect.objectContaining({ status: TripStatus.PENDING }),
    );

    expect(trip.status).toBe(TripStatus.PENDING);
    expect(tripRepository.update).toHaveBeenCalledWith(
      { id: trip.id, driverId: trip.driverId }, { status: TripStatus.PENDING, ongoingExpiryAnchorAt: expect.any(Date) },
    );
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('blocks driver cancellation of a linked request trip', async () => {
    const trip = {
      id: 'trip-request-pending',
      tripRequestId: 'request-3',
      driverId: 'driver-1',
      status: TripStatus.PENDING,
      availableSeats: 1,
      bookings: [],
      vehicle: null,
    };
    tripRepository.findOne.mockResolvedValue(trip);
    await expect(
      service.update(trip.id, trip.driverId, {
        status: TripStatus.CANCELLED,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(trip.status).toBe(TripStatus.PENDING);
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('refuses deletion of an active trip even without pickup', async () => {
    const trip = {
      id: 'trip-2',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      departureDate: new Date(Date.now() + 60 * 60 * 1000),
      bookings: [
        {
          id: 'booking-accepted',
          status: BookingStatus.ACCEPTED,
          pickedUp: false,
          pickedUpConfirmedByPassenger: false,
          droppedOff: false,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(service.remove('trip-2', 'driver-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('blocks deletion while a passenger is on board', async () => {
    const trip = {
      id: 'trip-3',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      departureDate: new Date(),
      bookings: [
        {
          id: 'booking-on-board',
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          pickedUpConfirmedByPassenger: false,
          droppedOff: false,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(service.remove('trip-3', 'driver-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('preserves history after the passenger has been dropped off', async () => {
    const trip = {
      id: 'trip-4',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      departureDate: new Date(),
      bookings: [
        {
          id: 'booking-dropped-off',
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          pickedUpConfirmedByPassenger: true,
          droppedOff: true,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(service.remove('trip-4', 'driver-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('preserves history when dropoff is recorded only by its timestamp', async () => {
    const trip = {
      id: 'trip-dropoff-timestamp',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      departureDate: new Date(),
      bookings: [
        {
          id: 'booking-dropoff-timestamp',
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          pickedUpAt: new Date(Date.now() - 30 * 60 * 1000),
          pickedUpConfirmedByPassenger: true,
          droppedOff: false,
          droppedOffAt: new Date(),
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(
      service.remove('trip-dropoff-timestamp', 'driver-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('preserves completed bookings even with legacy dropoff flags', async () => {
    const trip = {
      id: 'trip-5',
      driverId: 'driver-1',
      status: TripStatus.COMPLETED,
      departureDate: new Date(),
      bookings: [
        {
          id: 'booking-completed',
          status: BookingStatus.COMPLETED,
          pickedUp: true,
          pickedUpConfirmedByPassenger: true,
          droppedOff: false,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(service.remove('trip-5', 'driver-1')).rejects.toBeInstanceOf(BadRequestException);
    expect(bookingRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.delete).not.toHaveBeenCalled();
    expect(tripRepository.remove).not.toHaveBeenCalled();
  });

  it('blocks completion while an accepted passenger has not been dropped off', async () => {
    const trip = {
      id: 'trip-active',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      bookings: [
        {
          id: 'booking-active',
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          pickedUpConfirmedByPassenger: true,
          droppedOff: false,
          droppedOffConfirmedByPassenger: false,
        },
      ],
    };

    tripRepository.findOne.mockResolvedValue(trip);

    await expect(
      service.completeTrip('trip-active', 'driver-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('publishes the driver revenue notification after one successful completion transition', async () => {
    const trip = {
      id: 'trip-completed-with-revenue',
      driverId: 'driver-1',
      status: TripStatus.ACTIVE,
      driverSafetyEmergencyContactIds: [],
      bookings: [
        {
          id: 'booking-completed',
          status: BookingStatus.COMPLETED,
          droppedOff: true,
        },
      ],
    };
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      find: jest.fn().mockResolvedValue(trip.bookings),
      findOne: jest.fn().mockResolvedValue(trip),
      update: jest.fn(async (_entity, where, value) => tripRepository.update(where, value)),
    };
    Object.assign(tripRepository, { manager: { transaction: async work => work(manager) } });
    tripRepository.findOne.mockResolvedValue(trip);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: trip.id });

    await service.completeTrip(trip.id, trip.driverId);

    expect(service.walletService.awardLoyaltyForCompletedTrip).toHaveBeenCalledWith(
      expect.objectContaining({ id: trip.id, status: TripStatus.COMPLETED }),
    );
    expect(tripRepository.update).toHaveBeenCalledWith(
      { id: trip.id, driverId: trip.driverId, status: TripStatus.ACTIVE },
      expect.objectContaining({ status: TripStatus.COMPLETED }),
    );
    expect(
      service.driverSettlementsService.notifyDriverTripRevenue,
    ).toHaveBeenCalledWith(trip.driverId, trip.id);
  });

  it('rechecks missing loyalty on a completed-trip retry without repeating revenue notifications', async () => {
    const trip = {
      id: 'trip-retry', driverId: 'driver-1', status: TripStatus.COMPLETED,
      startedAt: new Date(Date.now() - 3600000), completedAt: new Date(),
    };
    tripRepository.findOne.mockResolvedValue(trip);
    jest.spyOn(service, 'findOne').mockResolvedValue(trip);
    await service.completeTrip(trip.id, trip.driverId);
    expect(service.walletService.awardLoyaltyForCompletedTrip).toHaveBeenCalledWith(trip);
    expect(service.driverSettlementsService.notifyDriverTripRevenue).not.toHaveBeenCalled();
    expect(tripRepository.update).not.toHaveBeenCalled();
  });
});

describe('TripsService started trip ETA expiration', () => {
  let service: any;
  let tripRepository: {
    find: jest.Mock;
    findOne: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    increment: jest.Mock;
  };
  let bookingRepository: { update: jest.Mock };
  let userRepository: { find: jest.Mock; findOne: jest.Mock; manager: any };
  let cacheService: { del: jest.Mock };
  let googleMapsService: { getDirections: jest.Mock };
  let weatherAwarenessService: { getRouteImpact: jest.Mock };

  const now = new Date('2026-05-20T12:00:00.000Z');
  let lockDriver: jest.Mock;

  beforeEach(() => {
    lockDriver = jest.fn().mockResolvedValue([{ id: 'driver-1' }]);
    tripRepository = {
      find: jest.fn(),
      findOne: jest.fn(),
      save: jest.fn().mockImplementation(async (trip) => trip),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      increment: jest.fn().mockResolvedValue(undefined),
    };
    const acceptedBookings: any = { getMany: jest.fn().mockResolvedValue([]) };
    for (const method of ['select', 'where', 'andWhere', 'orderBy']) acceptedBookings[method] = () => acceptedBookings;
    (tripRepository as any).manager = { transaction: (callback: any) => callback({
          query: lockDriver,
      getRepository: (entity: any) => entity === Trip ? tripRepository : { createQueryBuilder: () => acceptedBookings },
    }) };
    bookingRepository = {
      update: jest.fn().mockResolvedValue(undefined),
    };
    userRepository = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue({ id: 'driver-1', role: UserRole.DRIVER, isActive: true }),
      manager: { getRepository: () => ({
        findOne: jest.fn().mockResolvedValue({ status: 'approved' }),
        exists: jest.fn().mockResolvedValue(true),
      }) },
    };
    cacheService = {
      del: jest.fn().mockResolvedValue(undefined),
    };
    googleMapsService = {
      getDirections: jest.fn().mockResolvedValue({
        routes: [
          {
            legs: [{ duration: 30 * 60 }],
          },
        ],
      }),
    };
    weatherAwarenessService = {
      getRouteImpact: jest.fn().mockResolvedValue({
        heavyRain: false,
        dataAvailable: true,
        priceMultiplier: 1,
        etaMultiplier: 1,
        evaluatedZoneIds: ['cd-kinshasa-gombe'],
        affectedZoneIds: [],
      }),
    };

    service = new TripsService(
      tripRepository as any,
      {} as any,
      bookingRepository as any,
      userRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      cacheService as any,
      {} as any,
      {} as any,
      {} as any,
      googleMapsService as any,
      {} as any,
      weatherAwarenessService as any,
      { recordDriverLocation: jest.fn().mockResolvedValue(undefined) } as any,
      {} as any,
      { notifyDriverTripRevenue: jest.fn().mockResolvedValue(null) } as any,
      { awardLoyaltyForCompletedTrip: jest.fn().mockResolvedValue(null) } as any,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  function buildPendingTrip() {
    return {
      id: 'trip-1',
      driverId: 'driver-1',
      status: TripStatus.PENDING,
      startedAt: null,
      estimatedArrivalDate: null,
      departureDate: new Date('2026-05-20T12:00:00.000Z'),
      departureLocation: 'Gombe',
      departureReference: null,
      departurePoint: {
        type: 'Point',
        coordinates: [15.2663, -4.325],
      },
      arrivalLocation: 'Limete',
      arrivalReference: null,
      arrivalPoint: {
        type: 'Point',
        coordinates: [15.3222, -4.4419],
      },
      currentLocation: null,
      availableSeats: 0,
      pricePerSeat: 0,
      bookings: [],
      driverSafetyEmergencyContactIds: [],
      driver: { id: 'driver-1', fcmToken: null },
      vehicle: null,
    };
  }

  it('stores an estimated arrival date when a driver starts a trip', async () => {
    jest.useFakeTimers().setSystemTime(now);
    const trip = buildPendingTrip();
    tripRepository.findOne
      .mockResolvedValueOnce(trip)
      .mockResolvedValueOnce(null);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'trip-1' });

    await service.startTrip('trip-1', 'driver-1');

    expect(lockDriver).toHaveBeenCalledWith(
      expect.stringContaining('FOR NO KEY UPDATE'),
      ['driver-1'],
    );
    expect(lockDriver.mock.invocationCallOrder[0]).toBeLessThan(
      tripRepository.update.mock.invocationCallOrder[0],
    );
    expect(googleMapsService.getDirections).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: { lat: -4.325, lng: 15.2663 },
        destination: { lat: -4.4419, lng: 15.3222 },
        mode: 'driving',
        departureTime: Math.floor(now.getTime() / 1000),
        region: 'CD',
      }),
      { timeoutMs: 2000 },
    );
    expect(tripRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'trip-1', driverId: 'driver-1', status: TripStatus.PENDING, startedAt: expect.anything() }),
      expect.objectContaining({
        status: TripStatus.ACTIVE,
        startedAt: now,
        estimatedArrivalDate: new Date('2026-05-20T12:30:00.000Z'),
      }),
    );
  });

  it('still starts with the fallback ETA when the directions deadline expires', async () => {
    jest.useFakeTimers().setSystemTime(now);
    googleMapsService.getDirections.mockRejectedValueOnce(new Error('deadline'));
    tripRepository.findOne.mockResolvedValueOnce(buildPendingTrip()).mockResolvedValueOnce(null);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'trip-1' });
    await service.startTrip('trip-1', 'driver-1');
    expect(tripRepository.update).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      status: TripStatus.ACTIVE,
      estimatedArrivalDate: new Date(now.getTime() + 6 * 60 * 60 * 1000),
    }));
  });

  it('increases the ETA by 40 percent during heavy rain', async () => {
    jest.useFakeTimers().setSystemTime(now);
    const trip = buildPendingTrip();
    weatherAwarenessService.getRouteImpact.mockResolvedValueOnce({
      heavyRain: true,
      dataAvailable: true,
      priceMultiplier: 1.3,
      etaMultiplier: 1.4,
      evaluatedZoneIds: ['cd-kinshasa-gombe'],
      affectedZoneIds: ['cd-kinshasa-gombe'],
    });
    tripRepository.findOne
      .mockResolvedValueOnce(trip)
      .mockResolvedValueOnce(null);
    jest.spyOn(service, 'findOne').mockResolvedValue({ id: 'trip-1' });

    await service.startTrip('trip-1', 'driver-1');

    expect(tripRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'trip-1', status: TripStatus.PENDING }),
      expect.objectContaining({
        estimatedArrivalDate: new Date('2026-05-20T12:42:00.000Z'),
      }),
    );
  });

  it('does not expire a started trip before six hours after its estimated arrival', async () => {
    tripRepository.find.mockResolvedValueOnce([]);

    await service.markExpiredTripsNow(now);

    expect(tripRepository.find).toHaveBeenCalledTimes(1);
    expect(tripRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.update).not.toHaveBeenCalled();
  });
  it('does not start or notify a trip whose expiry won the concurrent transition', async () => {
    const trip = buildPendingTrip();
    tripRepository.findOne.mockResolvedValueOnce(trip).mockResolvedValueOnce(null);
    tripRepository.update.mockResolvedValueOnce({ affected: 0 });
    const notify = jest.spyOn(service, 'notifyDriverEmergencyContacts').mockResolvedValue(undefined);
    await expect(service.startTrip('trip-1', 'driver-1')).rejects.toThrow('statut du trajet a changé');
    expect(notify).not.toHaveBeenCalled();
    expect(cacheService.del).not.toHaveBeenCalled();
    expect(tripRepository.save).not.toHaveBeenCalled();
  });

  it('does not expire a started trip even once six hours have passed after its estimated arrival', async () => {
    tripRepository.find.mockResolvedValueOnce([]);

    await service.markExpiredTripsNow(now);

    expect(tripRepository.find).toHaveBeenCalledTimes(1);
    expect(tripRepository.update).not.toHaveBeenCalled();
    expect(bookingRepository.update).not.toHaveBeenCalled();
  });
});

describe('TripsService interruption confirmation', () => {
  it.each([undefined, 'guest-request'])('notifies passengers after the atomic pause without completing bookings (guest %s)', async guestRequestId => {
    const service: any = Object.create(TripsService.prototype);
    const request = { id: 'request', trip: { id: 'trip', status: TripStatus.PENDING } };
    const workflow = { respond: jest.fn().mockResolvedValue({ request, confirmation: {}, paused: true }) };
    jest.spyOn(service, 'driverInterruptionWorkflow', 'get').mockReturnValue(workflow);
    service.driverTripInterruptionRepository = { findOneOrFail: jest.fn().mockResolvedValue(request) };
    service.notifyDriverAboutDriverInterruptionCompleted = jest.fn();
    service.notifyPassengersAboutDriverInterruptionCompleted = jest.fn();
    service.invalidateDriverInterruptionCaches = jest.fn();
    service.findOne = jest.fn().mockResolvedValue(request.trip);
    service.bookingsService = { applyDriverInterruptionFare: jest.fn(), settleDriverInterruptionFare: jest.fn() };
    await service.confirmDriverTripInterruption('trip', 'passenger', { bookingId: 'booking' }, guestRequestId);
    expect(workflow.respond).toHaveBeenCalledWith('trip', 'passenger', 'booking', true, undefined, guestRequestId, !!guestRequestId);
    expect(service.notifyPassengersAboutDriverInterruptionCompleted).toHaveBeenCalledWith(request.trip, request);
    expect(service.bookingsService.applyDriverInterruptionFare).not.toHaveBeenCalled();
    expect(service.bookingsService.settleDriverInterruptionFare).not.toHaveBeenCalled();
  });
});
