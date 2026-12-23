import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { BookingsModule } from '../bookings.module';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { AutomaticRideProgressRepository } from './automatic-ride-progress.repository';
import { TypeOrmAutomaticRideProgressRepository } from './typeorm-automatic-ride-progress.repository';
import { AutomaticRideProgressService } from '../progression/automatic-ride-progress.service';
import { AutomaticDropoffService } from '../progression/automatic-dropoff.service';
import { LocationHistoryService } from '../../common/services/location-history.service';
import { ArrivalAssistanceService } from '../arrival-assistance.service';
import { NO_RIDE_DISPUTE_SQL } from '../../ride-declarations/ride-declaration.policy';
import { readRideProgressBookings } from '../read-ride-progress';
import { enqueueRideProgress } from '../../tracking/ride-progress-queue';

jest.mock('../read-ride-progress', () => ({
  readRideProgressBookings: jest.fn(),
}));
jest.mock('../../tracking/ride-progress-queue', () => ({
  enqueueRideProgress: jest.fn(),
}));

const booking = { id: 'booking', tripId: 'trip', numberOfSeats: 1 };

function dropoffDb(bookings: { update: jest.Mock }) {
  const trip = { id: 'trip', status: 'ongoing', totalSeats: 3, availableSeats: 0 };
  const manager = {
    findOne: jest.fn(async () => trip),
    sum: jest.fn(async () => 2),
    update: jest.fn((entity, ...args) =>
      entity === Booking ? bookings.update(...args) : Promise.resolve({ affected: 1 })),
  };
  const db = { transaction: (work) => work(manager) } as unknown as DataSource;
  return { db, trip };
}

describe('automatic ride progress SQL adapter', () => {
  afterEach(() => jest.clearAllMocks());

  it('resolves the real module bindings without importing the facade into the new services', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const binding = providers.find(
      (p) => p.provide === AutomaticRideProgressRepository,
    );
    expect(binding).toEqual({
      provide: AutomaticRideProgressRepository,
      useClass: TypeOrmAutomaticRideProgressRepository,
    });
    expect(providers).toEqual(
      expect.arrayContaining([
        AutomaticRideProgressService,
        AutomaticDropoffService,
      ]),
    );
    const module = await Test.createTestingModule({
      providers: [
        AutomaticRideProgressService,
        AutomaticDropoffService,
        binding,
        { provide: getRepositoryToken(Booking), useValue: {} },
        { provide: DataSource, useValue: {} },
        { provide: LocationHistoryService, useValue: {} },
        { provide: ArrivalAssistanceService, useValue: {} },
      ],
    }).compile();
    try {
      expect(module.get(AutomaticRideProgressRepository)).toBeInstanceOf(
        TypeOrmAutomaticRideProgressRepository,
      );
      expect(module.get(AutomaticRideProgressService)).toBeInstanceOf(
        AutomaticRideProgressService,
      );
      expect(module.get(AutomaticDropoffService)).toBeInstanceOf(
        AutomaticDropoffService,
      );
    } finally {
      await module.close();
    }
  });

  it('reuses the fresh batched SQL reader and the durable versioned queue', async () => {
    const bookings = {} as any;
    const db = {} as DataSource;
    const repository = new TypeOrmAutomaticRideProgressRepository(bookings, db);
    const rows = [{ id: 'booking' }] as Booking[];
    jest.mocked(readRideProgressBookings).mockResolvedValue(rows);
    expect(await repository.findBookings('trip')).toBe(rows);
    expect(readRideProgressBookings).toHaveBeenCalledWith(bookings, 'trip');
    await repository.enqueue('trip');
    expect(enqueueRideProgress).toHaveBeenCalledWith(db, 'trip');
  });

  it.each([0, 1, undefined])(
    'confirms only one affected row (affected=%s), retaining dispute and state guards',
    async (affected) => {
      const bookings = { update: jest.fn().mockResolvedValue({ affected }) };
      const { db, trip } = dropoffDb(bookings);
      const repository = new TypeOrmAutomaticRideProgressRepository(bookings as any, db);
      const now = new Date();
      const patch = {
        status: BookingStatus.COMPLETED,
        pickedUp: true,
        pickedUpAt: now,
        passengerDestinationApproachNotifiedAt: now,
        droppedOff: true,
        droppedOffAt: now,
        dropoffDetectionMethod: 'automatic_driver_destination',
      };
      expect(await repository.confirmDropoff(booking, patch, null)).toBe(
        affected === 1,
      );
      expect(trip.availableSeats).toBe(affected === 1 ? 1 : 0);
      const [where, changes] = bookings.update.mock.calls[0];
      expect(where).toMatchObject({
        id: 'booking',
        status: BookingStatus.ACCEPTED,
        droppedOff: false,
      });
      expect(where.rideDeclarations.type).toBe('raw');
      expect(where.numberOfSeats).toBe(booking.numberOfSeats);
      expect(where.passengerDestinationPoint.type).toBe('isNull');
      expect(where.rideDeclarations.getSql('declarations')).toBe(
        NO_RIDE_DISPUTE_SQL('declarations'),
      );
      expect(changes).toBe(patch);
    },
  );

  it('compares the observed destination in SQL without interpolating coordinates', async () => {
    const bookings = { update: jest.fn().mockResolvedValue({ affected: 0 }) };
    const repository = new TypeOrmAutomaticRideProgressRepository(bookings as any, dropoffDb(bookings).db);
    const destination = { type: 'Point' as const, coordinates: [15.32, -4.33] };
    expect(await repository.confirmDropoff(booking, {} as any, destination)).toBe(false);
    const predicate = bookings.update.mock.calls[0][0].passengerDestinationPoint;
    expect(predicate.getSql('destination')).toBe('ST_DWithin(destination, ST_SetSRID(ST_GeomFromGeoJSON(:dropoffDestination), 4326)::geography, 0.001)');
    expect(predicate.objectLiteralParameters).toEqual({ dropoffDestination: JSON.stringify(destination) });
  });
});
