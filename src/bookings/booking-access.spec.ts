import { NotFoundException } from '@nestjs/common';
import type { RideDeclarationsService } from '../ride-declarations/ride-declarations.service';
import type { Booking } from './entities/booking.entity';
import { BookingsController } from './bookings.controller';
import type { DestinationExitQuotesService } from './destination-changes/destination-exit-quotes.service';
import { BookingsService } from './bookings.service';
import { BookingReadsService } from './queries/booking-reads.service';
import { TypeOrmBookingReadRepository } from './repositories/typeorm-booking-read.repository';

describe('booking detail participant access', () => {
  const booking = {
    id: 'booking',
    passengerId: 'passenger',
    trip: { driverId: 'driver' },
  };
  let service: BookingsService;
  let repository: { exists: jest.Mock; findOne: jest.Mock };
  let cache: { get: jest.Mock; set: jest.Mock };

  beforeEach(() => {
    repository = {
      exists: jest.fn().mockResolvedValue(true),
      findOne: jest.fn().mockResolvedValue(booking),
    };
    cache = { get: jest.fn(), set: jest.fn() };
    service = Object.assign(
      Object.create(BookingsService.prototype) as BookingsService,
      {
        reads: new BookingReadsService(new TypeOrmBookingReadRepository(
          repository as any, {} as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
          { find: jest.fn().mockResolvedValue([]) } as any,
        ), cache as any),
        bookingRepository: repository,
        cacheService: cache,
        logger: { debug: jest.fn(), warn: jest.fn() },
        passengerTripInterruptionRepository: {
          find: jest.fn().mockResolvedValue([]),
        },
        driverTripInterruptionRepository: {
          find: jest.fn().mockResolvedValue([]),
        },
      },
    );
  });

  it('passes the authenticated viewer, never a client-provided identity', async () => {
    const read = jest
      .spyOn(service, 'findOneForViewer')
      .mockResolvedValue(booking as Booking);
    const controller = new BookingsController(
      service,
      {} as RideDeclarationsService,
      {} as DestinationExitQuotesService,
    );
    await controller.findOne({ user: { userId: 'viewer' } }, booking.id);
    expect(read).toHaveBeenCalledWith(booking.id, 'viewer');
  });

  it('routes the existing mobile preview through the durable quote service with authenticated ownership', async () => {
    const preview = jest.fn().mockResolvedValue({ passengerAmount: 2000, quoteExpiresAt: '2026-12-17T12:01:00Z' });
    const controller = new BookingsController(service, {} as RideDeclarationsService,
      { preview } as unknown as DestinationExitQuotesService);
    const coordinates = { latitude: -4.32, longitude: 15.3 };
    const result = await controller.previewTripInterruption({ user: { userId: 'viewer' } }, booking.id, { coordinates });
    expect(preview).toHaveBeenCalledWith(booking.id, 'viewer', coordinates);
    expect(result).toMatchObject({ passengerAmount: 2000 });
  });

  it('keeps early stop estimates separate from durable exit quotes and ignores request GPS', async () => {
    const preview = jest.fn();
    const estimate = jest.spyOn(service, 'estimatePassengerStop').mockResolvedValue({
      bookingId: booking.id, currency: 'CDF', estimateSource: 'range', isEstimate: true,
      originalPassengerAmount: 8000, minimumAmount: 1500, prepaidAmount: 0, waitingFeeAmount: 0,
    });
    const controller = new BookingsController(service, {} as RideDeclarationsService,
      { preview } as unknown as DestinationExitQuotesService);
    const result = await controller.previewTripInterruption({ user: { userId: 'viewer' } },
      booking.id, { coordinates: { latitude: -4.32, longitude: 15.3 } }, 'early_stop');
    expect(estimate).toHaveBeenCalledWith(booking.id, 'viewer');
    expect(result).toMatchObject({ estimateSource: 'range' });
    expect(preview).not.toHaveBeenCalled();
  });

  it.each(['passenger', 'driver'])(
    'permits %s after a live, parameterized ownership check',
    async (viewer) => {
      cache.get.mockResolvedValue(booking);
      expect(await service.findOneForViewer(booking.id, viewer)).toBe(booking);
      expect(repository.exists).toHaveBeenCalledWith({
        where: [
          { id: booking.id, passengerId: viewer },
          { id: booking.id, trip: { driverId: viewer } },
        ],
      });
      expect(repository.exists.mock.invocationCallOrder[0]).toBeLessThan(
        cache.get.mock.invocationCallOrder[0],
      );
    },
  );

  it('rejects a non-participant before loading even a cached detail', async () => {
    repository.exists.mockResolvedValue(false);
    cache.get.mockResolvedValue(booking);
    await expect(
      service.findOneForViewer(booking.id, 'outsider'),
    ).rejects.toThrow(NotFoundException);
    expect(cache.get).not.toHaveBeenCalled();
    expect(repository.findOne).not.toHaveBeenCalled();
  });

  it('rejects missing viewer identity without broadening an ORM query', async () => {
    await expect(
      service.findOneForViewer(booking.id, undefined as unknown as string),
    ).rejects.toThrow(NotFoundException);
    expect(repository.exists).not.toHaveBeenCalled();
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('fails closed if the ownership query fails, even with a populated cache', async () => {
    repository.exists.mockRejectedValue(new Error('database unavailable'));
    cache.get.mockResolvedValue(booking);
    await expect(
      service.findOneForViewer(booking.id, 'driver'),
    ).rejects.toThrow('database unavailable');
    expect(cache.get).not.toHaveBeenCalled();
  });

  it('preserves internal reads used after separately authorized mutations', async () => {
    cache.get.mockResolvedValue(booking);
    expect(await service.findOne(booking.id)).toBe(booking);
    expect(repository.exists).not.toHaveBeenCalled();
  });
});
