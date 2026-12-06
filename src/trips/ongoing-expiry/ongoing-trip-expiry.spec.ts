import { ConfigService } from '@nestjs/config';
import { OngoingTripExpiryService } from './ongoing-trip-expiry.service';
import { OngoingTripExpiryScheduler } from './ongoing-trip-expiry.scheduler';
import {
  isShortRoadDistance,
  validRoutePoint,
} from './ongoing-trip-expiry.policy';
import { isExpiredDeparture } from '../trip-read-policy';
import { TripStatus } from '../entities/trip.entity';
import { TripsService } from '../trips.service';

describe('short ongoing trip expiration', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const candidate = {
    id: 'trip',
    departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
    arrivalPoint: { type: 'Point', coordinates: [15.31, -4.31] },
  };
  const fixture = () => {
    const repository = {
      claim: jest.fn().mockResolvedValue([candidate]),
      expire: jest.fn().mockResolvedValue(true),
      defer: jest.fn().mockResolvedValue(undefined),
    };
    const maps = {
      getDirections: jest
        .fn()
        .mockResolvedValue({ routes: [{ legs: [{ distance: 12000 }] }] }),
    };
    return {
      repository,
      maps,
      service: new OngoingTripExpiryService(repository as any, maps as any),
    };
  };
  it.each([0, -1, NaN, Infinity, 30000, 45000])(
    'rejects invalid or non-short road distance %s',
    (meters) => {
      expect(isShortRoadDistance(meters)).toBe(false);
    },
  );
  it('accepts strictly less than 30 km', () =>
    expect(isShortRoadDistance(29999.99)).toBe(true));
  it.each([
    null,
    { type: 'Point', coordinates: [200, 5] },
    { type: 'Point', coordinates: [1, NaN] },
  ])('does not infer missing or invalid coordinates', (point) =>
    expect(validRoutePoint(point as any)).toBe(false),
  );
  it('uses the sum of all road legs and a bounded driving query', async () => {
    const f = fixture();
    f.maps.getDirections.mockResolvedValue({
      routes: [{ legs: [{ distance: 10000 }, { distance: 12000 }] }],
    });
    await f.service.tick(now);
    expect(f.repository.expire).toHaveBeenCalledWith(candidate, 22000, now);
    expect(f.maps.getDirections).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'driving', alternatives: false }),
      { timeoutMs: 5000 },
    );
    expect(f.repository.defer).not.toHaveBeenCalled();
  });
  it('does not expire a road over 30 km even when its endpoints are very close', async () => {
    const f = fixture();
    f.maps.getDirections.mockResolvedValue({
      routes: [{ legs: [{ distance: 31000 }] }],
    });
    await f.service.tick(now);
    expect(f.repository.expire).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(candidate, now);
  });
  it.each([
    { routes: [] },
    { routes: [{ legs: [] }] },
    { routes: [{ legs: [{ distance: -2 }] }] },
  ])('does not expire on unusable route %j', async (result) => {
    const f = fixture();
    f.maps.getDirections.mockResolvedValue(result as any);
    await f.service.tick(now);
    expect(f.repository.expire).not.toHaveBeenCalled();
  });
  it('continues after provider failure, records a retry and reports failure without leaking the cause', async () => {
    const f = fixture();
    f.repository.claim.mockResolvedValue([
      candidate,
      { ...candidate, id: 'next' },
    ]);
    f.maps.getDirections.mockRejectedValueOnce(
      new Error('provider details must stay private'),
    );
    await expect(f.service.tick(now)).rejects.toThrow(
      'ONGOING_TRIP_EXPIRY_RETRY_REQUIRED',
    );
    expect(f.repository.expire).toHaveBeenCalledTimes(1);
    expect(f.repository.expire.mock.calls[0][0].id).toBe('next');
    expect(f.repository.defer).toHaveBeenCalledWith(candidate, now);
  });
  it('defers a concurrent route/status change rejected by SQL', async () => {
    const f = fixture();
    f.repository.expire.mockResolvedValue(false);
    await f.service.tick(now);
    expect(f.repository.defer).toHaveBeenCalledWith(candidate, now);
  });
  it('does not call Google without valid coordinates', async () => {
    const f = fixture();
    f.repository.claim.mockResolvedValue([
      { ...candidate, departurePoint: null },
    ]);
    await f.service.tick(now);
    expect(f.maps.getDirections).not.toHaveBeenCalled();
  });
  it.each(['true', 'false'])(
    'runs the API fallback only when BullMQ is disabled (%s)',
    async (enabled) => {
      const domain = { tick: jest.fn().mockResolvedValue(undefined) };
      const scheduler = new OngoingTripExpiryScheduler(
        new ConfigService({ BULLMQ_ENABLED: enabled }),
        domain as any,
      );
      await scheduler.scheduledTick();
      expect(domain.tick).toHaveBeenCalledTimes(enabled === 'true' ? 0 : 1);
    },
  );
  it('exposes explicit ongoing expiration without mistaking every old ongoing trip for an expired one', () => {
    const trip = {
      status: TripStatus.EXPIRED,
      startedAt: new Date(0),
      departureDate: new Date(0),
    };
    expect(isExpiredDeparture(trip)).toBe(true);
    expect(isExpiredDeparture({ ...trip, status: TripStatus.ACTIVE })).toBe(
      false,
    );
  });
  it.each([
    [TripStatus.ACTIVE, TripStatus.EXPIRED],
    [TripStatus.EXPIRED, TripStatus.PENDING],
    [TripStatus.EXPIRED, TripStatus.ACTIVE],
    [TripStatus.EXPIRED, TripStatus.COMPLETED],
  ])(
    'rejects driver attempts to set/reopen an expiration (%s -> %s)',
    async (status, next) => {
      const service = Object.create(TripsService.prototype);
      service.logger = { log: jest.fn() };
      service.tripRepository = {
        findOne: jest.fn().mockResolvedValue({ id: 'trip', status }),
      };
      await expect(
        service.update('trip', 'driver', { status: next }),
      ).rejects.toThrow('réservée au traitement automatique');
    },
  );
});
