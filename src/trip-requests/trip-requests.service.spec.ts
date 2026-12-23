import { BadRequestException } from '@nestjs/common';
import { Vehicle, VehicleType } from '../vehicles/entities/vehicle.entity';
import { DriverOfferStatus } from './entities/driver-offer.entity';
import { TripRequest, TripRequestStatus } from './entities/trip-request.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { TripRequestsService } from './trip-requests.service';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import { enqueueTransactionalNotification } from '../notifications/transactional-notification';
jest.mock('../notifications/transactional-notification', () => ({ enqueueTransactionalNotification: jest.fn() }));

const attachCreateTransaction = (repository: any) => {
  repository.manager.transaction = (work: any) => work({
    findOne: jest.fn().mockResolvedValue({ isActive: true, status: UserStatus.ACTIVE }),
    getRepository: () => repository,
  });
};

const attachEditTransaction = (repository: any, request: any) => {
  request.updatedAt = new Date();
  const update = jest.fn().mockResolvedValue({ affected: 1 });
  const requests = { findOne: jest.fn().mockImplementation(async () => ({ ...request })), update };
  repository.manager = { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }), transaction: (work: any) => work({
    getRepository: (entity: any) => entity === TripRequest ? requests : {
      exists: jest.fn().mockResolvedValue(false), update: jest.fn().mockResolvedValue({ affected: 0 }),
    },
  }) };
  return update;
};

const eligibleDriverRepository = () => ({
  findOne: jest.fn().mockResolvedValue({
    id: 'driver-1',
    role: UserRole.DRIVER,
    isActive: true,
    status: UserStatus.ACTIVE,
  }),
  manager: {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === KycDocument) {
        return {
          findOne: jest.fn().mockResolvedValue({ status: KycStatus.APPROVED }),
        };
      }
      if (entity === Vehicle) {
        return { exists: jest.fn().mockResolvedValue(true) };
      }
      throw new Error('Unexpected repository in driver eligibility fixture');
    }),
  },
});

describe('TripRequestsService recommended price', () => {
  it('recommends 2000 FC per kilometer in heavy rain without the former multiplier', async () => {
    const weatherAwarenessService = {
      getRouteImpact: jest.fn().mockResolvedValue({
        heavyRain: true,
        dataAvailable: true,
        priceMultiplier: 1.3,
        etaMultiplier: 1.4,
        evaluatedZoneIds: ['cd-kinshasa-gombe'],
        affectedZoneIds: ['cd-kinshasa-gombe'],
      }),
    };
    const service = new TripRequestsService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      weatherAwarenessService as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValueOnce({
        type: 'Point',
        coordinates: [15.3136, -4.3073],
      })
      .mockResolvedValueOnce({
        type: 'Point',
        coordinates: [15.403, -4.4075],
      });
    jest
      .spyOn(service as any, 'calculatePricingRoute')
      .mockResolvedValue({ distanceMeters: 5000, durationSeconds: null, durationInTrafficSeconds: null, distanceSource: 'google_directions' });

    const recommendation = await service.recommendPrice({
      departureLocation: 'Gombe',
      arrivalLocation: "N'djili",
      numberOfSeats: 2,
      vehicleType: VehicleType.CAR,
    });

    expect(recommendation.vehicleType).toBe(VehicleType.CAR);
    expect(recommendation.pricePerKmPerPassenger).toBe(2000);
    expect(recommendation.recommendedPricePerSeat).toBe(10000);
    expect(recommendation.recommendedTotalPrice).toBe(20000);
    expect(recommendation.weatherImpact.priceMultiplier).toBe(2000 / 1500);
  });

  it('recommends 1200 FC per kilometer for two-wheel motorcycles in normal conditions', async () => {
    const weatherAwarenessService = {
      getRouteImpact: jest.fn().mockResolvedValue({
        heavyRain: false,
        dataAvailable: true,
        priceMultiplier: 1,
        etaMultiplier: 1,
        evaluatedZoneIds: [],
        affectedZoneIds: [],
      }),
    };
    const service = new TripRequestsService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      weatherAwarenessService as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValueOnce({
        type: 'Point',
        coordinates: [15.3136, -4.3073],
      })
      .mockResolvedValueOnce({
        type: 'Point',
        coordinates: [15.403, -4.4075],
      });
    jest
      .spyOn(service as any, 'calculatePricingRoute')
      .mockResolvedValue({ distanceMeters: 5000, durationSeconds: null, durationInTrafficSeconds: null, distanceSource: 'google_directions' });

    const recommendation = await service.recommendPrice({
      departureLocation: 'Gombe',
      arrivalLocation: "N'djili",
      numberOfSeats: 1,
      vehicleType: VehicleType.MOTORCYCLE_TWO_WHEELS,
    });

    expect(recommendation.vehicleType).toBe(VehicleType.MOTORCYCLE_TWO_WHEELS);
    expect(recommendation.pricePerKmPerPassenger).toBe(1200);
    expect(recommendation.recommendedPricePerSeat).toBe(6000);
    expect(recommendation.recommendedTotalPrice).toBe(6000);
  });

  it('returns every vehicle choice with its respective price', async () => {
    const weatherAwarenessService = {
      getRouteImpact: jest.fn().mockResolvedValue({
        heavyRain: false,
        dataAvailable: true,
        priceMultiplier: 1,
        etaMultiplier: 1,
        evaluatedZoneIds: [],
        affectedZoneIds: [],
      }),
    };
    const service = new TripRequestsService(
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      weatherAwarenessService as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValue({
        type: 'Point',
        coordinates: [15.3136, -4.3073],
      });
    jest
      .spyOn(service as any, 'calculatePricingRoute')
      .mockResolvedValue({ distanceMeters: 5000, durationSeconds: null, durationInTrafficSeconds: null, distanceSource: 'google_directions' });

    const result = await service.getVehicleOptions({
      departureLocation: 'Gombe',
      arrivalLocation: "N'djili",
      numberOfSeats: 2,
    });

    expect(result.options).toEqual([
      expect.objectContaining({
        vehicleType: VehicleType.CAR,
        recommendedPricePerSeat: 7500,
        recommendedTotalPrice: 15000,
      }),
      expect.objectContaining({
        vehicleType: VehicleType.MOTORCYCLE_TWO_WHEELS,
        recommendedPricePerSeat: 6000,
        recommendedTotalPrice: 12000,
      }),
      expect.objectContaining({
        vehicleType: VehicleType.MOTORCYCLE_THREE_WHEELS,
        recommendedPricePerSeat: 5000,
        recommendedTotalPrice: 10000,
      }),
    ]);
  });
});

describe('TripRequestsService optional seat count', () => {
  it.each([undefined, 2500, 3000, 6000].flatMap(price => [
    [price, undefined], [price, [VehicleType.CAR, VehicleType.MOTORCYCLE_TWO_WHEELS]],
  ] as const))('stores one seat and preserves the confirmed price %s with types %j', async (confirmedPrice, vehicleTypes) => {
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      create: jest.fn().mockImplementation((request) => request),
      save: jest.fn().mockImplementation(async (request) => ({
        ...request,
        id: 'request-1',
      })),
    };
    attachCreateTransaction(tripRequestRepository);
    const service = new TripRequestsService(
      tripRequestRepository as any,
      {} as any,
      {
        findOne: jest.fn().mockResolvedValue({ id: 'passenger-1' }),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    jest
      .spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValue({
        type: 'Point',
        coordinates: [15.3136, -4.3073],
      });
    const calculatePrice = jest
      .spyOn(service as any, 'calculateRecommendedPricePerSeat')
      .mockResolvedValue(2500);
    jest
      .spyOn(service as any, 'notifyDriversAboutTripRequest')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: 'request-1' } as any);

    const now = Date.now();
    await service.create('passenger-1', {
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDateMin: new Date(now + 30 * 60 * 1000).toISOString(),
      departureDateMax: new Date(now + 90 * 60 * 1000).toISOString(),
      vehicleType: VehicleType.CAR,
      ...(confirmedPrice !== undefined ? { maxPricePerSeat: confirmedPrice } : {}),
      ...(vehicleTypes ? { vehicleTypes: [...vehicleTypes] } : {}),
    });

    expect(tripRequestRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ numberOfSeats: 1, maxPricePerSeat: confirmedPrice ?? 2500,
        vehicleType: VehicleType.CAR, vehicleTypes: vehicleTypes ?? [VehicleType.CAR] }),
    );
    expect(calculatePrice).toHaveBeenCalledTimes(confirmedPrice === undefined ? 1 : 0);
  });
});

describe('TripRequestsService KYC seat limit', () => {
  const buildCreateService = (kycStatus: KycStatus) => {
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn(),
      create: jest.fn().mockImplementation((request) => request),
      save: jest.fn().mockImplementation(async (request) => ({
        ...request,
        id: 'request-extra-seats',
      })),
    };
    attachCreateTransaction(tripRequestRepository);
    const userRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'passenger-1',
        kycDocuments: [{ status: kycStatus }],
      }),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      {} as any,
      userRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    return { service, tripRequestRepository, userRepository };
  };

  it('allows an approved passenger to request three seats', async () => {
    const { service, tripRequestRepository, userRepository } = buildCreateService(
      KycStatus.APPROVED,
    );
    jest
      .spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValue({ type: 'Point', coordinates: [15.3, -4.3] });
    jest
      .spyOn(service as any, 'calculateRecommendedPricePerSeat')
      .mockResolvedValue(2500);
    jest
      .spyOn(service as any, 'notifyDriversAboutTripRequest')
      .mockResolvedValue(undefined);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: 'request-extra-seats' } as any);
    const now = Date.now();

    await service.create('passenger-1', {
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDateMin: new Date(now + 30 * 60 * 1000).toISOString(),
      departureDateMax: new Date(now + 90 * 60 * 1000).toISOString(),
      vehicleType: VehicleType.MOTORCYCLE_THREE_WHEELS,
      numberOfSeats: 3,
    });

    expect(tripRequestRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ numberOfSeats: 3 }),
    );
    expect(userRepository.findOne).toHaveBeenCalledWith({ where: { id: 'passenger-1' },
      relations: ['kycDocuments'], select: { id: true, kycDocuments: { id: true, status: true } } });
  });

  it('allows an approved passenger to update a request to three seats', async () => {
    const { service, tripRequestRepository } = buildCreateService(
      KycStatus.APPROVED,
    );
    const tripRequest = {
      id: 'request-to-update',
      passengerId: 'passenger-1',
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: null,
      arrivalPoint: null,
      departureDateMin: new Date(Date.now() + 30 * 60 * 1000),
      departureDateMax: new Date(Date.now() + 90 * 60 * 1000),
      numberOfSeats: 1,
      vehicleType: VehicleType.CAR,
      status: TripRequestStatus.PENDING,
      driverOffers: [],
    };
    tripRequestRepository.findOne.mockResolvedValue(tripRequest);
    const update = attachEditTransaction(tripRequestRepository, tripRequest);
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: tripRequest.id, numberOfSeats: 3 } as any);

    await service.update('passenger-1', tripRequest.id, {
      numberOfSeats: 3,
    });

    expect(tripRequest.numberOfSeats).toBe(3);
    expect(update).toHaveBeenCalledWith(
      tripRequest.id, expect.objectContaining({ numberOfSeats: 3 }),
    );
  });

  it('requires an approved KYC to request more than two seats', async () => {
    const { service, tripRequestRepository } = buildCreateService(
      KycStatus.PENDING,
    );
    const now = Date.now();

    await expect(
      service.create('passenger-1', {
        departureLocation: 'Gombe',
        arrivalLocation: 'Limete',
        departureDateMin: new Date(now + 30 * 60 * 1000).toISOString(),
        departureDateMax: new Date(now + 90 * 60 * 1000).toISOString(),
        vehicleType: VehicleType.CAR,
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

    expect(tripRequestRepository.create).not.toHaveBeenCalled();
  });
});

describe('TripRequestsService vehicle type update', () => {
  const buildService = () => {
    const tripRequest = {
      id: 'request-1',
      passengerId: 'passenger-1',
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departurePoint: {
        type: 'Point',
        coordinates: [15.3136, -4.3073],
      },
      arrivalPoint: {
        type: 'Point',
        coordinates: [15.403, -4.4075],
      },
      numberOfSeats: 1,
      maxPricePerSeat: 2500,
      vehicleType: VehicleType.CAR,
      status: TripRequestStatus.PENDING,
      driverOffers: [],
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue(tripRequest),
      save: jest.fn().mockImplementation(async (request) => request),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    jest
      .spyOn(service, 'findOne')
      .mockResolvedValue({ id: tripRequest.id } as any);

    const update = attachEditTransaction(tripRequestRepository, tripRequest);
    return { service, tripRequest, tripRequestRepository, update };
  };

  it('changes the vehicle type without recalculating the confirmed price when no new price is sent', async () => {
    const { service, tripRequest, update } = buildService();
    const calculateRecommendedPricePerSeat = jest
      .spyOn(service as any, 'calculateRecommendedPricePerSeat')
      .mockResolvedValue(5000);

    await service.update('passenger-1', 'request-1', {
      vehicleType: VehicleType.MOTORCYCLE_TWO_WHEELS,
    });

    expect(calculateRecommendedPricePerSeat).not.toHaveBeenCalled();
    expect(tripRequest.vehicleType).toBe(VehicleType.MOTORCYCLE_TWO_WHEELS);
    expect(tripRequest.maxPricePerSeat).toBe(2500);
    expect(update).toHaveBeenCalledWith(tripRequest.id, expect.objectContaining({ vehicleType: VehicleType.MOTORCYCLE_TWO_WHEELS }));
  });

  it.each([
    { departureReference: 'Gare centrale' },
    { arrivalLocation: 'Lemba' },
    { departureCoordinates: [15.32, -4.32] },
    { maxPricePerSeat: null },
  ])('preserves the confirmed price for a non-price change: %j', async (payload) => {
    const { service, tripRequest } = buildService();
    jest.spyOn(service as any, 'resolvePointFromCoordinatesOrAddress')
      .mockResolvedValue(tripRequest.departurePoint);
    const calculatePrice = jest.spyOn(service as any, 'calculateRecommendedPricePerSeat');

    await service.update('passenger-1', 'request-1', payload as any);

    expect(tripRequest.maxPricePerSeat).toBe(2500);
    expect(calculatePrice).not.toHaveBeenCalled();
  });

  it('keeps the passenger custom ceiling when it is sent with the new vehicle type', async () => {
    const { service, tripRequest } = buildService();
    const calculateRecommendedPricePerSeat = jest.spyOn(
      service as any,
      'calculateRecommendedPricePerSeat',
    );

    await service.update('passenger-1', 'request-1', {
      vehicleType: VehicleType.MOTORCYCLE_THREE_WHEELS,
      maxPricePerSeat: 6500,
    });

    expect(calculateRecommendedPricePerSeat).not.toHaveBeenCalled();
    expect(tripRequest.vehicleType).toBe(VehicleType.MOTORCYCLE_THREE_WHEELS);
    expect(tripRequest.maxPricePerSeat).toBe(6500);
  });
});

describe('TripRequestsService motorcycle capacity', () => {
  it.each([
    [VehicleType.MOTORCYCLE_TWO_WHEELS, 3],
    [VehicleType.MOTORCYCLE_THREE_WHEELS, 4],
  ])('rejects an oversized offer for %s', async (type, availableSeats) => {
    const now = Date.now();
    const tripRequestRepository = {
      manager: { query: jest.fn().mockResolvedValue([{ allowed: 1 }]), getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue({
        id: 'request-1',
        passengerId: 'passenger-1',
        departureLocation: 'Gombe',
        arrivalLocation: 'Limete',
        departureDateMin: new Date(now + 30 * 60 * 1000),
        departureDateMax: new Date(now + 90 * 60 * 1000),
        maxPricePerSeat: null,
        numberOfSeats: 1,
        status: TripRequestStatus.PENDING,
        driverOffers: [],
      }),
    };
    const driverOfferRepository = {
      exists: jest.fn().mockResolvedValue(false),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    };
    const vehicleRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'vehicle-1',
        ownerId: 'driver-1',
        type,
        isActive: true,
      }),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      driverOfferRepository as any,
      eligibleDriverRepository() as any,
      vehicleRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.createDriverOffer('driver-1', 'request-1', {
        proposedDepartureDate: new Date(now + 60 * 60 * 1000).toISOString(),
        pricePerSeat: 2500,
        availableSeats,
        vehicleId: 'vehicle-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(driverOfferRepository.create).not.toHaveBeenCalled();
  });

  it('rejects a driver vehicle that differs from the passenger choice', async () => {
    const now = Date.now();
    const tripRequestRepository = {
      manager: { query: jest.fn().mockResolvedValue([{ allowed: 1 }]), getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue({
        id: 'request-1',
        passengerId: 'passenger-1',
        departureLocation: 'Gombe',
        arrivalLocation: 'Limete',
        departureDateMin: new Date(now + 30 * 60 * 1000),
        departureDateMax: new Date(now + 90 * 60 * 1000),
        maxPricePerSeat: null,
        numberOfSeats: 1,
        vehicleType: VehicleType.CAR,
        status: TripRequestStatus.PENDING,
        driverOffers: [],
      }),
    };
    const driverOfferRepository = {
      exists: jest.fn().mockResolvedValue(false),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
    };
    const vehicleRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'vehicle-1',
        ownerId: 'driver-1',
        type: VehicleType.MOTORCYCLE_TWO_WHEELS,
        isActive: true,
      }),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      driverOfferRepository as any,
      eligibleDriverRepository() as any,
      vehicleRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.createDriverOffer('driver-1', 'request-1', {
        proposedDepartureDate: new Date(now + 60 * 60 * 1000).toISOString(),
        pricePerSeat: 2500,
        availableSeats: 1,
        vehicleId: 'vehicle-1',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TRIP_REQUEST_VEHICLE_TYPE_MISMATCH',
        message:
          'Cette commande nécessite le type Voiture. Sélectionnez un véhicule actif correspondant.',
      }),
    });

    expect(driverOfferRepository.create).not.toHaveBeenCalled();
  });
});

describe('TripRequestsService unaccepted request expiration', () => {
  beforeEach(() => jest.mocked(enqueueTransactionalNotification).mockReset());
  const buildService = (
    tripRequestRepository: Record<string, unknown>,
    notificationService: Record<string, jest.Mock> = {},
  ) =>
    new TripRequestsService(
      { ...tripRequestRepository, manager: { transaction: async work => work({ getRepository: () => tripRequestRepository }) } } as any,
      {} as any,
      {
        findOne: jest.fn().mockResolvedValue({ id: 'driver-1', role: UserRole.DRIVER }),
      } as any,
      {} as any,
      {} as any,
      notificationService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

  it('keeps an old unaccepted request visible until three hours after its departure window', async () => {
    const now = Date.now();
    const request = {
      id: 'request-recent',
      status: TripRequestStatus.PENDING,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 13 * 60 * 60 * 1000),
      departureDateMax: new Date(now - 2 * 60 * 60_000),
      driverOffers: [],
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      find: jest.fn().mockResolvedValue([request]),
      update: jest.fn(),
    };
    const service = buildService(tripRequestRepository);
    jest
      .spyOn(service as any, 'sanitizeTripRequest')
      .mockImplementation(async (tripRequest: any) => ({
        id: tripRequest.id,
        status: tripRequest.status,
      }));

    const result = await service.findAll('driver-1');

    expect(result).toEqual([
      expect.objectContaining({
        id: 'request-recent',
        status: TripRequestStatus.PENDING,
      }),
    ]);
    expect(tripRequestRepository.update).not.toHaveBeenCalled();
    expect(
      tripRequestRepository.find.mock.calls[0][0].where,
    ).not.toHaveProperty('createdAt');
  });

  it('sends a push-only expiration notification when no driver was accepted', async () => {
    const now = Date.now();
    const request = {
      id: 'request-unanswered',
      passengerId: 'passenger-1',
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      status: TripRequestStatus.PENDING,
      departureDateMax: new Date(now - 12 * 60 * 60 * 1000 - 1),
      driverOffers: [],
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      find: jest.fn().mockResolvedValue([request]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const notificationService = {
      sendNotificationToUser: jest.fn().mockResolvedValue(true),
    };
    const service = buildService(tripRequestRepository, notificationService);
    jest.spyOn(service as any, 'sanitizeTripRequest').mockResolvedValue({
      id: request.id,
      status: TripRequestStatus.EXPIRED,
    });

    await service.findByPassenger(request.passengerId);

    expect(enqueueTransactionalNotification).toHaveBeenCalledTimes(1);
    expect(enqueueTransactionalNotification).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ userId: request.passengerId,
      title: 'Commande de trajet expirée', body: expect.stringContaining("aucun conducteur ne l'a acceptée"),
      data: expect.objectContaining({
        type: 'trip_request_expired',
        presentation: 'push_only',
        tripRequestId: request.id,
        status: TripRequestStatus.EXPIRED,
        reason: 'no_driver_accepted',
      }) }),
    );
    expect(notificationService.sendNotificationToUser).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ type: 'trip_request_driver_overdue' }),
    );
  });

  it('expires unaccepted requests after three hours and keeps accepted requests for two hours', async () => {
    const now = Date.now();
    const unansweredRequest = {
      id: 'request-unanswered',
      status: TripRequestStatus.PENDING,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 13 * 60 * 60 * 1000 - 1),
      departureDateMax: new Date(now - 12 * 60 * 60 * 1000 - 1),
      driverOffers: [],
    };
    const unacceptedOfferRequest = {
      id: 'request-offer-not-accepted',
      status: TripRequestStatus.OFFERS_RECEIVED,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMax: new Date(now - 29 * 24 * 60 * 60 * 1000),
      driverOffers: [{ id: 'offer-1', status: DriverOfferStatus.PENDING }],
    };
    const acceptedRequest = {
      id: 'request-accepted',
      status: TripRequestStatus.OFFERS_RECEIVED,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMax: new Date(now - 60 * 60 * 1000),
      driverOffers: [{ id: 'offer-2', status: DriverOfferStatus.ACCEPTED }],
    };
    const freshOfferRequest = {
      id: 'request-fresh-offer',
      status: TripRequestStatus.OFFERS_RECEIVED,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 2 * 60 * 60 * 1000),
      departureDateMax: new Date(now + 10_000),
      driverOffers: [{ id: 'offer-3', status: DriverOfferStatus.PENDING }],
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      find: jest
        .fn()
        .mockResolvedValue([
          unansweredRequest,
          unacceptedOfferRequest,
          acceptedRequest,
          freshOfferRequest,
        ]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = buildService(tripRequestRepository);
    jest
      .spyOn(service as any, 'sanitizeTripRequest')
      .mockImplementation(async (tripRequest: any) => ({
        id: tripRequest.id,
        status: tripRequest.status,
      }));

    const result = await service.findAll('driver-1');

    expect(unansweredRequest.status).toBe(TripRequestStatus.EXPIRED);
    expect(unacceptedOfferRequest.status).toBe(TripRequestStatus.EXPIRED);
    expect(acceptedRequest.status).toBe(TripRequestStatus.OFFERS_RECEIVED);
    expect(freshOfferRequest.status).toBe(TripRequestStatus.OFFERS_RECEIVED);
    expect(result).toEqual([
      expect.objectContaining({
        id: 'request-fresh-offer',
        status: TripRequestStatus.OFFERS_RECEIVED,
      }),
    ]);
    expect(tripRequestRepository.update).toHaveBeenCalledTimes(2);
    expect(tripRequestRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'request-unanswered',
      }),
      { status: TripRequestStatus.EXPIRED },
    );
    expect(tripRequestRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'request-offer-not-accepted',
      }),
      { status: TripRequestStatus.EXPIRED },
    );
  });

  it('rejects a driver response once the three-hour deadline has passed', async () => {
    const now = Date.now();
    const tripRequest = {
      id: 'request-expired',
      passengerId: 'passenger-1',
      status: TripRequestStatus.PENDING,
      createdAt: new Date(now - 30 * 24 * 60 * 60 * 1000),
      departureDateMin: new Date(now - 13 * 60 * 60 * 1000 - 1),
      departureDateMax: new Date(now - 12 * 60 * 60 * 1000 - 1),
      driverOffers: [],
    };
    const tripRequestRepository = {
      findOne: jest.fn().mockResolvedValue(tripRequest),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }),
        transaction: async work => work({ getRepository: () => tripRequestRepository }) },
    };
    const driverOfferRepository = {
      exists: jest.fn().mockResolvedValue(false),
      findOne: jest.fn(),
      create: jest.fn(),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      driverOfferRepository as any,
      eligibleDriverRepository() as any,
      {} as any,
      {} as any,
      { sendNotificationToUser: jest.fn().mockResolvedValue(true) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.createDriverOffer('driver-1', tripRequest.id, {
        proposedDepartureDate: new Date(now + 60 * 60 * 1000).toISOString(),
        pricePerSeat: 1000,
        availableSeats: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(tripRequest.status).toBe(TripRequestStatus.EXPIRED);
    expect(driverOfferRepository.create).not.toHaveBeenCalled();
  });
});

describe('TripRequestsService failed provisional booking', () => {
  for (const path of ['direct', 'selected'] as const) {
    for (const cleanupFails of [false, true]) {
      it(`${path}: compensates the exact provisional trip and preserves the original error (cleanup fails: ${cleanupFails})`, async () => {
        const now = Date.now();
        const request = {
          id: 'request-test', passengerId: 'passenger-test',
          status: path === 'direct' ? TripRequestStatus.PENDING : TripRequestStatus.DRIVER_SELECTED,
          selectedDriverId: path === 'selected' ? 'driver-test' : null,
          departureDateMin: new Date(now + 60000), departureDateMax: new Date(now + 3600000),
          vehicleType: VehicleType.CAR, numberOfSeats: 1, maxPricePerSeat: 8500, driverOffers: [],
        };
        const failure = new Error('booking insert failed');
        const requests = { manager: { query: jest.fn(async (sql: string) => sql.includes('ST_DWithin') ? [{ allowed: 1 }] : []), getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
          findOne: jest.fn().mockResolvedValue(request), save: jest.fn() };
        const trips = { create: jest.fn().mockResolvedValue({ id: 'trip-test' }),
          ensureDriverCanStartTrip: jest.fn(),
          cancelFailedRequestTrip: cleanupFails ? jest.fn().mockRejectedValue(new Error('cleanup failed')) : jest.fn(),
        };
        const service = new TripRequestsService(
          requests as any,
          { findOne: jest.fn().mockResolvedValue({ proposedDepartureDate: request.departureDateMin, availableSeats: 1 }) } as any,
          { findOne: jest.fn().mockResolvedValue({ id: 'driver-test' }) } as any,
          { findOne: jest.fn().mockResolvedValue({ id: 'vehicle-test', type: VehicleType.CAR, isActive: true }) } as any,
          {} as any, {} as any, trips as any,
          { create: jest.fn().mockRejectedValue(failure) } as any,
          {} as any, {} as any, {} as any, {} as any,
        );
        await expect(path === 'direct'
          ? service.acceptTripRequest('driver-test', request.id, {})
          : service.startTripFromRequest(request.id, 'driver-test')).rejects.toBe(failure);
        expect(trips.cancelFailedRequestTrip).toHaveBeenCalledWith('trip-test', 'driver-test', request.id);
        expect(requests.save).not.toHaveBeenCalled();
      });
    }
  }
});

describe('TripRequestsService passenger KYC requirements', () => {
  it('rejects direct driver acceptance when KYC is required and the passenger is not approved', async () => {
    const now = Date.now();
    const tripRequest = {
      id: 'request-kyc',
      passengerId: 'passenger-1',
      passenger: { id: 'passenger-1' },
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDateMin: new Date(now + 30 * 60 * 1000),
      departureDateMax: new Date(now + 90 * 60 * 1000),
      maxPricePerSeat: 5000,
      numberOfSeats: 1,
      vehicleType: VehicleType.CAR,
      paymentMode: 'cash',
      status: TripRequestStatus.PENDING,
      tripId: null,
      driverOffers: [],
    };
    const tripRequestRepository = {
      manager: { query: jest.fn(async (sql: string) => sql.includes('ST_DWithin') ? [{ allowed: 1 }] : []), getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue(tripRequest),
      save: jest.fn(),
    };
    const userRepository = {
      findOne: jest.fn(async ({ where }: any) => {
        if (where.id === 'driver-1') {
          return { id: 'driver-1' };
        }
        if (where.id === 'passenger-1') {
          return {
            id: 'passenger-1',
            kycDocuments: [{ status: KycStatus.PENDING }],
          };
        }
        return null;
      }),
    };
    const tripsService = {
      create: jest.fn(),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      { update: jest.fn() } as any,
      userRepository as any,
      { findOne: jest.fn() } as any,
      {} as any,
      {} as any,
      tripsService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.acceptTripRequest('driver-1', tripRequest.id, {
        requiresPassengerKyc: true,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PASSENGER_KYC_REQUIRED',
        action: 'complete_kyc',
        tripRequestId: tripRequest.id,
        driverId: 'driver-1',
      }),
    });

    expect(tripsService.create).not.toHaveBeenCalled();
    expect(tripRequestRepository.save).not.toHaveBeenCalled();
  });

  it('rejects passenger acceptance of a driver offer that requires KYC when the passenger is not approved', async () => {
    const now = Date.now();
    const offer = {
      id: 'offer-kyc',
      driverId: 'driver-1',
      vehicleId: 'vehicle-1',
      vehicle: {
        id: 'vehicle-1',
        type: VehicleType.CAR,
        isActive: true,
      },
      status: DriverOfferStatus.PENDING,
      requiresPassengerKyc: true,
      pricePerSeat: 5000,
      proposedDepartureDate: new Date(now + 60 * 60 * 1000),
    };
    const tripRequest = {
      id: 'request-offer-kyc',
      passengerId: 'passenger-1',
      passenger: { id: 'passenger-1' },
      departureLocation: 'Gombe',
      arrivalLocation: 'Limete',
      departureDateMin: new Date(now + 30 * 60 * 1000),
      departureDateMax: new Date(now + 90 * 60 * 1000),
      numberOfSeats: 1,
      vehicleType: VehicleType.CAR,
      status: TripRequestStatus.OFFERS_RECEIVED,
      driverOffers: [offer],
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue(tripRequest),
      save: jest.fn(),
    };
    const driverOfferRepository = {
      exists: jest.fn().mockResolvedValue(false),
      save: jest.fn(),
    };
    const userRepository = {
      findOne: jest.fn().mockResolvedValue({
        id: 'passenger-1',
        kycDocuments: [{ status: KycStatus.REJECTED }],
      }),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      driverOfferRepository as any,
      userRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await expect(
      service.acceptDriverOffer('passenger-1', tripRequest.id, {
        offerId: offer.id,
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PASSENGER_KYC_REQUIRED',
        action: 'complete_kyc',
        tripRequestId: tripRequest.id,
        offerId: offer.id,
        driverId: 'driver-1',
      }),
    });

    expect(driverOfferRepository.save).not.toHaveBeenCalled();
    expect(tripRequestRepository.save).not.toHaveBeenCalled();
  });
});

describe('TripRequestsService cancellation after driver acceptance', () => {
  const buildService = (tripRequest: Record<string, unknown>, trip?: any) => {
    tripRequest.updatedAt = new Date();
    const linkedBookings = {
      find: jest.fn().mockResolvedValue(trip?.bookings ?? []),
      exists: jest.fn().mockResolvedValue(false),
    };
    const tripRequestRepository = {
      manager: {
        getRepository: entity => entity === Trip ? { findOne: jest.fn().mockResolvedValue(trip) } : linkedBookings,
        transaction: jest.fn(),
      },
      findOne: jest.fn().mockResolvedValue(tripRequest),
      save: jest.fn((payload: unknown) => Promise.resolve(payload)),
    };
    const driverOfferRepository = {
      exists: jest.fn().mockResolvedValue(false),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    tripRequestRepository.manager.transaction.mockImplementation(work => work({
      getRepository: entity => entity === TripRequest ? tripRequestRepository : entity === Booking ? linkedBookings : driverOfferRepository,
    }));
    const tripsService = {
      findOne: jest.fn().mockResolvedValue(trip),
    };
    const bookingsService = {
      cancel: jest.fn().mockResolvedValue(undefined),
    };
    const service = new TripRequestsService(
      tripRequestRepository as any,
      driverOfferRepository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      tripsService as any,
      bookingsService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );

    return {
      service,
      linkedBookings,
      tripRequestRepository,
      driverOfferRepository,
      tripsService,
      bookingsService,
    };
  };

  it('allows cancellation after an offer was accepted and before a trip exists', async () => {
    const tripRequest = {
      id: 'request-accepted-offer',
      passengerId: 'passenger-1',
      status: TripRequestStatus.DRIVER_SELECTED,
      tripId: null,
    };
    const dependencies = buildService(tripRequest);

    await dependencies.service.cancel('passenger-1', tripRequest.id);

    expect(tripRequest.status).toBe(TripRequestStatus.CANCELLED);
    expect(dependencies.tripRequestRepository.save).toHaveBeenCalledWith(
      tripRequest,
    );
    expect(dependencies.tripsService.findOne).not.toHaveBeenCalled();
    expect(dependencies.bookingsService.cancel).not.toHaveBeenCalled();
    expect(dependencies.driverOfferRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        tripRequestId: tripRequest.id,
        status: expect.anything(),
      }),
      { status: DriverOfferStatus.CANCELLED },
    );
  });

  it('rejects a stale complete cancellation after a concurrent driver change', async () => {
    const request = { id: 'request', passengerId: 'passenger', selectedDriverId: 'first',
      tripId: null, status: TripRequestStatus.DRIVER_SELECTED };
    const dependencies = buildService(request);
    dependencies.tripRequestRepository.findOne.mockResolvedValueOnce(request)
      .mockResolvedValueOnce({ ...request, selectedDriverId: 'next' });
    await expect(dependencies.service.cancel('passenger', request.id)).rejects.toMatchObject({ status: 409 });
    expect(dependencies.tripRequestRepository.save).not.toHaveBeenCalled();
    expect(dependencies.driverOfferRepository.update).not.toHaveBeenCalled();
  });

  it('cancels the accepted booking when the generated trip has not started', async () => {
    const tripRequest = {
      id: 'request-with-trip',
      passengerId: 'passenger-1',
      status: TripRequestStatus.DRIVER_SELECTED,
      tripId: 'trip-1',
    };
    const dependencies = buildService(tripRequest, {
      id: 'trip-1',
      status: TripStatus.PENDING,
      startedAt: null,
      bookings: [
        {
          id: 'booking-1',
          passengerId: 'passenger-1',
          status: BookingStatus.ACCEPTED,
        },
      ],
    });

    await dependencies.service.cancel('passenger-1', tripRequest.id);

    expect(dependencies.bookingsService.cancel).toHaveBeenCalledWith(
      'booking-1',
      'passenger-1',
    );
    expect(tripRequest.status).toBe(TripRequestStatus.CANCELLED);
  });

  it.each([BookingStatus.BOARDING_UNCERTAIN, BookingStatus.COMPLETED])(
    'keeps the selection when storage shows %s despite an empty trip cache', async status => {
      const request = { id: 'request', tripId: 'trip', status: TripRequestStatus.DRIVER_SELECTED };
      const f = buildService(request, { id: 'trip', status: TripStatus.PENDING, bookings: [{ id: 'b', status }] });
      f.tripsService.findOne.mockResolvedValue({ id: 'trip', status: TripStatus.PENDING, bookings: [] });
      await expect(f.service.cancel('passenger', request.id)).rejects.toMatchObject({ status: 409 });
      expect(f.tripsService.findOne).not.toHaveBeenCalled();
      expect(f.bookingsService.cancel).not.toHaveBeenCalled();
      expect(f.tripRequestRepository.save).not.toHaveBeenCalled();
      expect(f.driverOfferRepository.update).not.toHaveBeenCalled();
    },
  );

  it('does not close the request if another active booking is found under the request lock', async () => {
    const request = { id: 'request', tripId: 'trip', status: TripRequestStatus.DRIVER_SELECTED };
    const f = buildService(request, { id: 'trip', status: TripStatus.PENDING, bookings: [] });
    f.linkedBookings.exists.mockResolvedValue(true);
    await expect(f.service.cancel('passenger', request.id)).rejects.toMatchObject({ status: 409 });
    expect(f.tripRequestRepository.save).not.toHaveBeenCalled();
    expect(f.driverOfferRepository.update).not.toHaveBeenCalled();
  });

  it('rejects cancellation once the generated trip has started', async () => {
    const tripRequest = {
      id: 'request-started',
      passengerId: 'passenger-1',
      status: TripRequestStatus.DRIVER_SELECTED,
      tripId: 'trip-active',
    };
    const dependencies = buildService(tripRequest, {
      id: 'trip-active',
      status: TripStatus.ACTIVE,
      startedAt: new Date(),
      bookings: [],
    });

    await expect(
      dependencies.service.cancel('passenger-1', tripRequest.id),
    ).rejects.toThrow('le trajet a déjà démarré');

    expect(dependencies.bookingsService.cancel).not.toHaveBeenCalled();
    expect(dependencies.tripRequestRepository.save).not.toHaveBeenCalled();
    expect(dependencies.driverOfferRepository.update).not.toHaveBeenCalled();
  });
});

describe('TripRequestsService overdue selected driver recovery', () => {
  const createService = (overrides?: {
    tripRequestRepository?: Record<string, unknown>;
    notificationService?: Record<string, unknown>;
    tripsService?: Record<string, unknown>;
    bookingsService?: Record<string, unknown>;
    recoveryService?: Record<string, unknown>;
  }) =>
    new TripRequestsService(
      (overrides?.tripRequestRepository ?? {}) as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      (overrides?.notificationService ?? {}) as any,
      (overrides?.tripsService ?? {}) as any,
      (overrides?.bookingsService ?? {}) as any,
      {} as any,
      {} as any,
      {} as any,
      (overrides?.recoveryService ?? {}) as any,
    );

  it('claims an overdue request once and sends the passenger notification used by the modal', async () => {
    const now = new Date('2026-09-08T15:14:25.000Z');
    const request = {
      id: 'request-overdue',
      passengerId: 'passenger-1',
      selectedDriverId: 'driver-1',
      tripId: 'trip-1',
      status: TripRequestStatus.DRIVER_SELECTED,
      departureDateMax: new Date('2026-09-08T15:00:00.000Z'),
    };
    const queryBuilder = {
      where: jest.fn(),
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      take: jest.fn(),
      getMany: jest.fn().mockResolvedValue([request]),
    };
    Object.values(queryBuilder)
      .filter((value) => value !== queryBuilder.getMany)
      .forEach((mock) => mock.mockReturnValue(queryBuilder));
    const tripRequestRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: { transaction: async work => work({ getRepository: () => tripRequestRepository }) },
    };
    const notificationService = {
      sendNotificationToUser: jest.fn().mockResolvedValue(true),
    };
    const service = createService({
      tripRequestRepository,
      notificationService,
    });

    await service.notifyPassengersAboutOverdueDriverPickup(now);

    const overdueCandidatePredicates = queryBuilder.andWhere.mock.calls.map(
      ([predicate]) => String(predicate),
    );
    expect(overdueCandidatePredicates).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"linkedTrip"."id" = request."tripId"::uuid'),
        expect.stringContaining(
          '"passengerBooking"."tripId" = request."tripId"::uuid',
        ),
      ]),
    );
    expect(tripRequestRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: request.id,
        status: TripRequestStatus.DRIVER_SELECTED,
        selectedDriverId: request.selectedDriverId,
      }),
      { driverPickupOverdueNotifiedAt: expect.any(Date) },
    );
    expect(enqueueTransactionalNotification).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: request.passengerId, data: expect.objectContaining({
        type: 'trip_request_driver_overdue',
        recipientUserId: request.passengerId,
        tripRequestId: request.id,
      }) }),
    );
    expect(notificationService.sendNotificationToUser).not.toHaveBeenCalled();
  });

  it('lets the passenger release an overdue driver and returns the reopened request', async () => {
    const selectedRequest = {
      id: 'request-overdue',
      passengerId: 'passenger-1',
      selectedDriverId: 'driver-1',
      tripId: null,
      status: TripRequestStatus.DRIVER_SELECTED,
      departureDateMax: new Date(Date.now() - 60_000),
    };
    const tripRequestRepository = {
      manager: { getRepository: () => ({ exists: jest.fn().mockResolvedValue(false) }) },
      findOne: jest.fn().mockResolvedValue(selectedRequest),
    };
    const recoveryService = {
      reopenAfterPassengerReleasesOverdueDriver: jest.fn().mockResolvedValue({
        ...selectedRequest,
        selectedDriverId: null,
        status: TripRequestStatus.PENDING,
      }),
    };
    const service = createService({
      tripRequestRepository,
      recoveryService,
    });
    jest.spyOn(service, 'findOne').mockResolvedValue({
      id: selectedRequest.id,
      status: TripRequestStatus.PENDING,
    } as any);

    await expect(
      service.releaseOverdueSelectedDriver(
        selectedRequest.passengerId,
        selectedRequest.id,
      ),
    ).resolves.toEqual(
      expect.objectContaining({ status: TripRequestStatus.PENDING }),
    );
    expect(
      recoveryService.reopenAfterPassengerReleasesOverdueDriver,
    ).toHaveBeenCalledWith(selectedRequest.id, selectedRequest.passengerId, true);
  });

  it('refuses to release the driver after the passenger was picked up', async () => {
    const selectedRequest = {
      id: 'request-picked-up',
      passengerId: 'passenger-1',
      selectedDriverId: 'driver-1',
      tripId: 'trip-1',
      status: TripRequestStatus.DRIVER_SELECTED,
      departureDateMax: new Date(Date.now() - 60_000),
    };
    const recoveryService = {
      reopenAfterPassengerReleasesOverdueDriver: jest.fn(),
    };
    const service = createService({
      tripRequestRepository: {
        findOne: jest.fn().mockResolvedValue(selectedRequest),
      },
      tripsService: {
        findOne: jest.fn().mockResolvedValue({
          id: selectedRequest.tripId,
          bookings: [
            {
              id: 'booking-1',
              passengerId: selectedRequest.passengerId,
              status: BookingStatus.ACCEPTED,
              pickedUp: true,
            },
          ],
        }),
      },
      recoveryService,
    });

    await expect(
      service.releaseOverdueSelectedDriver(
        selectedRequest.passengerId,
        selectedRequest.id,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(
      recoveryService.reopenAfterPassengerReleasesOverdueDriver,
    ).not.toHaveBeenCalled();
  });
});
