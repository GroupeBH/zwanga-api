import { NotFoundException } from '@nestjs/common';
import { BookingReadsService } from './booking-reads.service';
import { BookingsService } from '../bookings.service';
import { Test } from '@nestjs/testing';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BookingsModule } from '../bookings.module';
import { BookingReadRepository } from '../repositories/booking-read.repository';
import { TypeOrmBookingReadRepository } from '../repositories/typeorm-booking-read.repository';
import { Booking } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import {
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
} from '../../trips/entities/trip-interruption.entity';
import { CacheService } from '../../common/services/cache.service';

describe('booking read use cases', () => {
  it('resolves the real module read providers through Nest without database/network I/O', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const binding = providers.find(
      (provider: { provide?: unknown }) =>
        provider.provide === BookingReadRepository,
    );
    expect(binding).toEqual({
      provide: BookingReadRepository,
      useClass: TypeOrmBookingReadRepository,
    });
    expect(providers).toContain(BookingReadsService);
    const orm = { find: jest.fn(), findOne: jest.fn(), exists: jest.fn() };
    const module = await Test.createTestingModule({
      providers: [
        BookingReadsService,
        binding,
        ...[
          Booking,
          Trip,
          PassengerTripInterruptionRequest,
          DriverTripInterruptionRequest,
        ].map((entity) => ({
          provide: getRepositoryToken(entity),
          useValue: orm,
        })),
        { provide: CacheService, useValue: {} },
      ],
    }).compile();
    try {
      expect(module.get(BookingReadsService)).toBeInstanceOf(
        BookingReadsService,
      );
      expect(module.get(BookingReadRepository)).toBeInstanceOf(
        TypeOrmBookingReadRepository,
      );
      expect(orm.find).not.toHaveBeenCalled();
      expect(orm.findOne).not.toHaveBeenCalled();
      expect(orm.exists).not.toHaveBeenCalled();
    } finally {
      await module.close();
    }
  });
  const fixture = () => {
    const repository = {
      driverOwnsTrip: jest.fn().mockResolvedValue(true),
      tripBookings: jest.fn().mockResolvedValue([]),
    };
    const cache = {
      get: jest.fn().mockResolvedValue(['cached']),
      set: jest.fn(),
    };
    return {
      repository,
      cache,
      service: new BookingReadsService(repository as any, cache as any),
    };
  };

  it('checks driver ownership before any cached trip bookings', async () => {
    const { repository, cache, service } = fixture();
    expect(await service.findAllByTrip('t', 'driver')).toEqual(['cached']);
    expect(repository.driverOwnsTrip).toHaveBeenCalledWith('t', 'driver');
    expect(repository.driverOwnsTrip.mock.invocationCallOrder[0]).toBeLessThan(
      cache.get.mock.invocationCallOrder[0],
    );
    expect(repository.tripBookings).not.toHaveBeenCalled();
  });

  it('fails closed for an outsider, a missing identity and SQL failure', async () => {
    const { repository, cache, service } = fixture();
    await expect(service.findAllByTrip('t', '')).rejects.toThrow(
      NotFoundException,
    );
    expect(repository.driverOwnsTrip).not.toHaveBeenCalled();
    repository.driverOwnsTrip.mockResolvedValue(false);
    await expect(service.findAllByTrip('t', 'outsider')).rejects.toThrow(
      NotFoundException,
    );
    repository.driverOwnsTrip.mockRejectedValue(new Error('SQL unavailable'));
    await expect(service.findAllByTrip('t', 'driver')).rejects.toThrow(
      'SQL unavailable',
    );
    expect(cache.get).not.toHaveBeenCalled();
  });

  it.each([
    ['findPassengerHistory', ['owner', { limit: 10 }]],
    ['findMineForTrip', ['owner', 'trip']],
    ['findAllByPassenger', ['owner', true]],
    ['findAllByTrip', ['trip', 'driver']],
    ['findOneForViewer', ['booking', 'viewer']],
    ['findOne', ['booking']],
  ] as const)(
    'preserves the existing facade contract for %s',
    async (method, args) => {
      const result = { marker: 'unchanged' };
      const delegate = jest.fn().mockResolvedValue(result);
      const facade = Object.assign(Object.create(BookingsService.prototype), {
        reads: { [method]: delegate },
      });
      expect(await facade[method](...args)).toBe(result);
      expect(delegate).toHaveBeenCalledWith(...args);
    },
  );
});
