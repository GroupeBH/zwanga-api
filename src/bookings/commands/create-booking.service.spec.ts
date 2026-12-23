import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CreateBookingService } from './create-booking.service';
import { BookingCreationRepository } from '../repositories/booking-creation.repository';
import { TypeOrmBookingCreationRepository } from '../repositories/typeorm-booking-creation.repository';
import { BookingCreationLocationService } from '../booking-creation-location.service';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { WalletService } from '../../wallet/wallet.service';
import { BookingsModule } from '../bookings.module';
import { BookingsService } from '../bookings.service';
import { bookingRouteSignature } from '../booking-pickup-route';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';

function fixture() {
  const trip: Trip = Object.assign(new Trip(), {
    id: 'trip',
    driverId: 'driver',
    totalSeats: 4,
    availableSeats: 4,
    pricePerSeat: 5000,
    status: TripStatus.PENDING,
    bookings: [],
    departureLocation: 'A',
    arrivalLocation: 'B',
  } satisfies Partial<Trip>);
  const transaction = {
    trip: { ...trip },
    hasActiveBooking: jest.fn().mockResolvedValue(false),
    hasApprovedPassengerKyc: jest.fn().mockResolvedValue(true),
    acceptedSeatCount: jest.fn().mockResolvedValue(0),
    setAvailableSeats: jest.fn(),
    validateSelection: jest.fn(),
    selected: jest.fn(),
    saveBooking: jest.fn(async (booking: Booking) => ({
      ...booking,
      id: 'booking',
    })),
  };
  const repository = {
    preAccepted: false,
    findTrip: jest.fn().mockResolvedValue(trip),
    hasApprovedPassengerKyc: jest.fn().mockResolvedValue(true),
    findActiveBooking: jest.fn().mockResolvedValue(null),
    hasCompletedRide: jest.fn().mockResolvedValue(false),
    hasOtherSubsidyReservation: jest.fn().mockResolvedValue(false),
    newBooking: jest.fn((value) => ({
      status: BookingStatus.PENDING,
      ...value,
    })),
    withBookableTrip: jest.fn(async (_trip, _passenger, _seats, work) =>
      work(transaction),
    ),
  };
  const locations = {
    resolve: jest.fn(async () => ({
      passengerOrigin: 'A',
      passengerDestination: 'B',
      passengerOriginPoint: null,
      passengerDestinationPoint: null,
      validatedRouteSignature: bookingRouteSignature(trip),
    })),
  };
  const config = { get: jest.fn() };
  const wallet = { convertPointsToMoney: jest.fn(() => 10) };
  const command = new CreateBookingService(
    repository,
    locations as any,
    config as any,
    wallet as any,
  );
  const create = (extra = {}) =>
    command.execute('passenger', {
      tripId: trip.id,
      numberOfSeats: 1,
      ...extra,
    });
  return {
    trip,
    transaction,
    repository,
    locations,
    config,
    wallet,
    command,
    create,
  };
}

describe('booking creation command', () => {
  it('guest ride preserves the account and stores private contact only on the new booking', async () => {
    const { create, transaction, config } = fixture();
    const guestPassenger = { name: 'Invité Test', phone: '081 000 0000', consent: true };
    await expect(create({ guestPassenger })).rejects.toMatchObject({ status: 503 });
    config.get.mockImplementation(key => key === 'GUEST_RIDES_ENABLED' ? 'true' : undefined);
    await expect(create({ guestPassenger: { ...guestPassenger, phone: '+33123456789' } })).rejects.toMatchObject({ status: 400 });
    await expect(create({ guestPassenger: { ...guestPassenger, consent: false } })).rejects.toThrow();
    expect(transaction.saveBooking).not.toHaveBeenCalled();
    const saved = await create({ guestPassenger });
    expect(transaction.saveBooking).toHaveBeenCalledWith(expect.objectContaining({
      passengerId: 'passenger', isGuestRide: true, status: BookingStatus.PENDING,
      guestPassenger: { name: guestPassenger.name, phone: '+243810000000', consentedAt: expect.any(String),
        guestId: expect.stringMatching(/^[a-f0-9-]{36}$/) },
    }));
    expect(saved.guestPassenger).toBeUndefined();
  });

  it('guest ride checks passenger verification again while holding the trip lock', async () => {
    const { create, transaction, config } = fixture();
    config.get.mockImplementation(key => key === 'GUEST_RIDES_ENABLED' ? 'true' : undefined);
    transaction.trip.requiresPassengerKyc = true;
    await expect(create({ guestPassenger: { name: 'Test', phone: '0810000000', consent: true } }))
      .rejects.toThrow(/invitée/);
    expect(transaction.saveBooking).not.toHaveBeenCalled();
  });
  beforeAll(() => Logger.overrideLogger(false));
  it('binds the domain port and the compatibility adapter to the same singleton', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const binding = providers.find(
      (p) => p.provide === BookingCreationRepository,
    );
    expect(binding).toEqual({
      provide: BookingCreationRepository,
      useExisting: TypeOrmBookingCreationRepository,
    });
    expect(providers).toContain(CreateBookingService);
    expect(providers).toContain(BookingCreationLocationService);
    const module = await Test.createTestingModule({
      providers: [
        CreateBookingService,
        TypeOrmBookingCreationRepository,
        binding,
        ...[Booking, Trip, User].map((entity) => ({
          provide: getRepositoryToken(entity),
          useValue: {},
        })),
        { provide: BookingCreationLocationService, useValue: {} },
        { provide: ConfigService, useValue: {} },
        { provide: WalletService, useValue: {} },
      ],
    }).compile();
    try {
      expect(module.get(BookingCreationRepository)).toBe(
        module.get(TypeOrmBookingCreationRepository),
      );
      expect(module.get(CreateBookingService)).toBeInstanceOf(
        CreateBookingService,
      );
    } finally {
      await module.close();
    }
  });
  it('keeps pending seats untouched and finishes route checks before SQL locks', async () => {
    const f = fixture(),
      booking = await f.create();
    expect(booking).toMatchObject({
      passengerId: 'passenger',
      status: BookingStatus.PENDING,
      grossPaymentAmount: 5000,
      paymentAmount: 5000,
      paymentCurrency: 'CDF',
    });
    expect(f.transaction.setAvailableSeats).not.toHaveBeenCalled();
    expect(f.locations.resolve.mock.invocationCallOrder[0]).toBeLessThan(
      f.repository.withBookableTrip.mock.invocationCallOrder[0],
    );
    expect(f.repository.hasCompletedRide).not.toHaveBeenCalled();
  });
  it.each([0, -1])(
    'rejects %s seats before any database work',
    async (numberOfSeats) => {
      const f = fixture();
      await expect(f.create({ numberOfSeats })).rejects.toThrow('au moins 1');
      expect(f.repository.findTrip).not.toHaveBeenCalled();
    },
  );
  it.each([
    'missing',
    'own',
    'closed',
    'no-total',
    'no-available',
    'full',
    'duplicate',
  ])('refuses %s trips before geocoding or insertion', async (reason) => {
    const f = fixture();
    if (reason === 'missing') f.repository.findTrip.mockResolvedValue(null);
    if (reason === 'own') f.trip.driverId = 'passenger';
    if (reason === 'closed') f.trip.status = TripStatus.COMPLETED;
    if (reason === 'no-total') f.trip.totalSeats = null as any;
    if (reason === 'no-available') f.trip.availableSeats = null as any;
    if (reason === 'full')
      f.trip.bookings = [
        { status: BookingStatus.ACCEPTED, numberOfSeats: 4 },
      ] as Booking[];
    if (reason === 'duplicate')
      f.repository.findActiveBooking.mockResolvedValue({} as any);
    await expect(f.create()).rejects.toThrow();
    expect(f.locations.resolve).not.toHaveBeenCalled();
    expect(f.repository.withBookableTrip).not.toHaveBeenCalled();
  });
  it.each(['trip', 'extra-seats'])(
    'retains the %s KYC requirement',
    async (type) => {
      const f = fixture();
      f.repository.hasApprovedPassengerKyc.mockResolvedValue(false);
      f.trip.requiresPassengerKyc = type === 'trip';
      await expect(
        f.create({ numberOfSeats: type === 'trip' ? 1 : 3 }),
      ).rejects.toMatchObject({ response: { code: 'PASSENGER_KYC_REQUIRED' } });
      expect(f.repository.newBooking).not.toHaveBeenCalled();
    },
  );
  it.each(['route', 'price', 'payment', 'duplicate'])(
    'rejects a %s changed before commit without saving',
    async (type) => {
      const f = fixture();
      if (type === 'route')
        f.transaction.trip.arrivalPoint = {
          type: 'Point',
          coordinates: [15.3, -4.3],
        };
      if (type === 'price') f.transaction.trip.pricePerSeat = 6000;
      if (type === 'payment')
        f.transaction.trip.acceptedPaymentModes = [TripPaymentMode.ELECTRONIC];
      if (type === 'duplicate')
        f.transaction.hasActiveBooking.mockResolvedValue(true);
      await expect(f.create()).rejects.toThrow();
      expect(f.transaction.saveBooking).not.toHaveBeenCalled();
      expect(f.transaction.selected).not.toHaveBeenCalled();
    },
  );
  it('keeps proposals separate from the public fare and refuses them for preaccepted offers', async () => {
    const f = fixture();
    expect(await f.create({ proposedPricePerSeat: 2500 })).toMatchObject({
      proposedPricePerSeat: 2500,
      grossPaymentAmount: 5000,
    });
    f.repository.preAccepted = true;
    await expect(f.create({ proposedPricePerSeat: 2500 })).rejects.toThrow(
      'tarif convenu',
    );
  });
  it('uses the existing subsidy cap and computes currency conversion outside the transaction', async () => {
    const f = fixture();
    f.trip.pricePerSeat = f.transaction.trip.pricePerSeat = 25000;
    f.config.get.mockImplementation((key) =>
      key === 'FIRST_TRIP_SUBSIDY_ENABLED' ? 'true' : undefined,
    );
    expect(await f.create()).toMatchObject({
      grossPaymentAmount: 25000,
      paymentAmount: 17500,
      zwangaSubsidyAmount: 7500,
    });
    f.config.get.mockImplementation((key) =>
      key === 'TRIP_PAYMENT_CURRENCY' ? 'USD' : undefined,
    );
    expect(await f.create()).toMatchObject({
      paymentCurrency: 'USD',
      cashCommissionTokenValue: 10,
      firstTripSubsidyApplied: false,
    });
    expect(
      f.wallet.convertPointsToMoney.mock.invocationCallOrder[0],
    ).toBeLessThan(f.repository.withBookableTrip.mock.invocationCallOrder[1]);
  });
  it('commits shared selection only after acceptance and seat updates', async () => {
    const f = fixture();
    f.repository.preAccepted = true;
    f.transaction.acceptedSeatCount.mockResolvedValue(1);
    expect(await f.create({ numberOfSeats: 2 })).toMatchObject({
      status: BookingStatus.ACCEPTED,
      acceptedAt: expect.any(Date),
    });
    expect(f.transaction.setAvailableSeats).toHaveBeenCalledWith(1);
    expect(
      f.transaction.validateSelection.mock.invocationCallOrder[0],
    ).toBeLessThan(f.transaction.saveBooking.mock.invocationCallOrder[0]);
    expect(f.transaction.saveBooking.mock.invocationCallOrder[0]).toBeLessThan(
      f.transaction.selected.mock.invocationCallOrder[0],
    );
  });
  it.each(['kyc', 'capacity', 'offer'])(
    'refuses a shared selection if %s changed under locks',
    async (type) => {
      const f = fixture();
      f.repository.preAccepted = true;
      if (type === 'kyc') {
        f.transaction.trip.requiresPassengerKyc = true;
        f.transaction.hasApprovedPassengerKyc.mockResolvedValue(false);
      }
      if (type === 'capacity')
        f.transaction.acceptedSeatCount.mockResolvedValue(4);
      if (type === 'offer')
        f.transaction.validateSelection.mockRejectedValue(
          Error('offer changed'),
        );
      await expect(f.create()).rejects.toThrow();
      expect(f.transaction.saveBooking).not.toHaveBeenCalled();
      expect(f.transaction.setAvailableSeats).not.toHaveBeenCalled();
    },
  );
  it('invalidates facade caches only after commit, never on failure', async () => {
    let resolve!: (booking: Booking) => void;
    const commit = new Promise<Booking>((done) => {
      resolve = done;
    });
    const creation = { execute: jest.fn(() => commit) },
      cache = { del: jest.fn() };
    const service = Object.assign(Object.create(BookingsService.prototype), {
      creation,
      cacheService: cache,
      logger: { log() {} },
    });
    const pending = service.create('passenger', {
      tripId: 'trip',
      numberOfSeats: 1,
    });
    expect(cache.del).not.toHaveBeenCalled();
    resolve({ id: 'booking' } as Booking);
    await pending;
    expect(cache.del).toHaveBeenCalledTimes(3);
    cache.del.mockClear();
    creation.execute.mockRejectedValue(Error('rollback'));
    await expect(
      service.create('passenger', { tripId: 'trip', numberOfSeats: 1 }),
    ).rejects.toThrow('rollback');
    expect(cache.del).not.toHaveBeenCalled();
  });
});
