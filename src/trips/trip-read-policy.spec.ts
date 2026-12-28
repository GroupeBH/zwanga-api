import { isExpiredDeparture, publicTripResponse, tripResponseForViewer } from './trip-read-policy';
import { SanitizedTrip, TripsService } from './trips.service';
import { BookingStatus } from '../bookings/entities/booking.entity';
import { compactDriverActivity } from './compact-driver-activity';
import { TripStatus } from './entities/trip.entity';

describe('Trip read privacy', () => {
  const trip = { id: 'trip', driverId: 'driver', isPrivate: true, status: 'ongoing',
    driver: { id: 'driver', phone: 'private-number' }, vehicle: { licensePlate: 'private-plate' },
    driverSafetyEmergencyContactIds: ['private-contact'], currentLocation: { coordinates: [1, 2] },
    bookings: [{ id: 'own', passengerId: 'passenger', status: BookingStatus.ACCEPTED },
      { id: 'other', passengerId: 'other-passenger', status: BookingStatus.ACCEPTED }] } as unknown as SanitizedTrip;
  it('does not expose contact, passenger, tracking or operational data in discovery', () => {
    const json = JSON.stringify(publicTripResponse(trip));
    for (const value of ['private-number', 'private-plate', 'private-contact', 'other-passenger', 'coordinates']) expect(json).not.toContain(value);
  });
  it('denies private detail to an outsider', () => {
    expect(() => tripResponseForViewer(trip, 'outsider', trip)).toThrow('Accès');
  });
  it('keeps only the passenger’s own booking and permits active tracking', () => {
    const result = tripResponseForViewer(trip, 'passenger', trip);
    expect(result.bookings).toEqual([trip.bookings[0]]);
    expect(result.currentLocation).toEqual(trip.currentLocation);
    expect(result).not.toHaveProperty('driverSafetyEmergencyContactIds');
  });
  it('preserves the driver’s management data', () => {
    expect(tripResponseForViewer(trip, 'driver', trip)).toEqual({ ...trip, isExpired: false });
  });
  it.each(['upcoming', 'ongoing'])('shares only the driver phone with a pending passenger of an %s trip', status => {
    const pending = { ...trip, status, departureDate: new Date('2099-01-01'),
      driver: { ...trip.driver, email: 'private@example.invalid' },
      lastLocationUpdateAt: new Date(),
      bookings: [{ ...trip.bookings[0], status: BookingStatus.PENDING }, trip.bookings[1]],
    } as SanitizedTrip;
    const result = tripResponseForViewer(pending, 'passenger', pending);
    expect(result.driver).toHaveProperty('phone', 'private-number');
    expect(result.driver).not.toHaveProperty('email');
    expect(result.vehicle).not.toHaveProperty('licensePlate');
    expect(result.currentLocation).toBeNull();
    expect(result.lastLocationUpdateAt).toBeNull();
    expect(result.bookings).toEqual([pending.bookings[0]]);
    expect(result.bookings[0].status).toBe(BookingStatus.PENDING);
    expect(JSON.stringify(publicTripResponse(pending))).not.toContain('private-number');
    const publicAccess = { ...pending, isPrivate: false };
    expect(tripResponseForViewer(pending, 'outsider', publicAccess).driver).not.toHaveProperty('phone');
  });
  it.each([BookingStatus.CANCELLED, BookingStatus.REJECTED, BookingStatus.EXPIRED, BookingStatus.NO_SHOW,
    BookingStatus.COMPLETED])('does not restore contact from a cached pending booking after %s', status => {
    const cached = { ...trip, bookings: [{ ...trip.bookings[0], status: BookingStatus.PENDING }] };
    const access = { ...cached, bookings: [{ ...trip.bookings[0], status }] };
    expect(tripResponseForViewer(cached, 'passenger', access).driver).not.toHaveProperty('phone');
  });
  it.each(['completed', 'cancelled', 'expired'])('does not grant pending contact on a %s trip', status => {
    const pending = { ...trip, status, bookings: [{ ...trip.bookings[0], status: BookingStatus.PENDING }] } as SanitizedTrip;
    expect(tripResponseForViewer(pending, 'passenger', pending).driver).not.toHaveProperty('phone');
  });
  it('does not grant pending contact for an expired departure or require the new booking in the shared cache', () => {
    const access = { ...trip, status: 'upcoming', startedAt: null,
      departureDate: new Date('2099-01-01'),
      bookings: [{ ...trip.bookings[0], status: BookingStatus.PENDING }] } as SanitizedTrip;
    const cached = { ...trip, bookings: [] };
    expect(tripResponseForViewer(cached, 'passenger', access).driver).toHaveProperty('phone', 'private-number');
    expect(tripResponseForViewer(cached, 'passenger', { ...access,
      departureDate: new Date('2000-01-01') }).driver).not.toHaveProperty('phone');
  });
  it('checks fresh ownership before reading a potentially privileged cached detail', async () => {
    const service: any = Object.create(TripsService.prototype);
    service.tripRepository = { findOne: jest.fn().mockResolvedValue({ ...trip, bookings: [] }) };
    service.findOne = jest.fn().mockResolvedValue(trip);
    await expect(service.findOneForViewer('trip', 'passenger')).rejects.toThrow('Accès');
    expect(service.findOne).not.toHaveBeenCalled();
    service.tripRepository.findOne.mockResolvedValue({ ...trip, bookings: [{ ...trip.bookings[0], status: BookingStatus.CANCELLED }] });
    const result = await service.findOneForViewer('trip', 'passenger');
    expect(result.currentLocation).toBeNull();
    expect(result.driver).not.toHaveProperty('phone');
    expect(result.bookings[0].status).toBe(BookingStatus.CANCELLED);
    expect(service.tripRepository.findOne).toHaveBeenCalledTimes(2);
  });
  it('does not serve cached live coordinates after the trip has ended on the server', () => {
    const result = tripResponseForViewer(trip, 'passenger', { ...trip, status: 'completed' as any });
    expect(result.currentLocation).toBeNull();
    expect(result.status).toBe('completed');
  });
  it.each(['upcoming', 'completed'])('identifies a never-started expired %s departure without disclosing owner data', status => {
    const expired = { ...trip, isPrivate: false, status, startedAt: null,
      departureDate: new Date('2000-01-01T08:00:00Z'), canReprogram: true } as SanitizedTrip;
    const publicView = tripResponseForViewer(expired, 'outsider', expired);
    expect(publicView.isExpired).toBe(true);
    expect(publicView).not.toHaveProperty('canReprogram');
    expect(publicView.driver).not.toHaveProperty('phone');
    expect(publicView.bookings).toEqual([]);
    const ownerView = tripResponseForViewer(expired, 'driver', expired);
    expect(ownerView).toMatchObject({ id: trip.id, isExpired: true, canReprogram: true });
    expect(ownerView.bookings).toEqual(trip.bookings);
  });
  it.each([
    ['ongoing', null, '2000-01-01'], ['cancelled', null, '2000-01-01'],
    ['completed', new Date('2000-01-01'), '2000-01-01'], ['completed', undefined, '2000-01-01'],
    ['upcoming', null, '2099-01-01'], ['upcoming', null, 'invalid'],
  ])('does not mislabel %s with start %s and departure %s', (status, startedAt, departure) => {
    expect(isExpiredDeparture({ ...trip, status, startedAt, departureDate: new Date(departure as string) } as SanitizedTrip)).toBe(false);
  });
  it('distinguishes a real pause from a ride expired after starting in driver lists and cached details', async () => {
    const startedAt = new Date('2026-01-01T09:00:00Z');
    const paused = {
      id: 'paused', driverId: 'driver', bookings: [], startedAt,
      status: TripStatus.PENDING, departureDate: new Date('2026-01-01T08:00:00Z'),
    };
    const expired = {
      ...paused, id: 'expired', status: TripStatus.EXPIRED,
      expiredAt: new Date('2026-01-01T15:00:00Z'),
    };
    const service: TripsService = Object.assign(Object.create(TripsService.prototype), {
      logger: { debug: jest.fn() },
      tripRepository: { find: jest.fn().mockResolvedValue([paused, expired]) },
      buildUserRatingsMap: jest.fn().mockResolvedValue(new Map()),
      subscriptionsService: { getPremiumFeaturesForUsers: jest.fn().mockResolvedValue(new Map()) },
    });
    const list = await service.findByDriver('driver', true);
    const closed = { status: 'expired', isExpired: true, startedAt, canReprogram: false };
    expect(list[0]).toMatchObject({ status: 'upcoming', isExpired: false, startedAt });
    expect(list[1]).toMatchObject(closed);
    expect(compactDriverActivity(list).items[1]).toMatchObject(closed);
    const cached = { ...list[0], id: expired.id, startedAt: null, canReprogram: true };
    expect(tripResponseForViewer(cached, 'driver', list[1])).toMatchObject(closed);
  });
  it('uses the current server status even when the detail cache still says upcoming', () => {
    const stale = { ...trip, isPrivate: false, status: 'upcoming', startedAt: null,
      departureDate: new Date('2000-01-01') } as SanitizedTrip;
    const current = { ...stale, status: 'ongoing' } as SanitizedTrip;
    expect(tripResponseForViewer(stale, 'outsider', current).isExpired).toBe(false);
    expect(tripResponseForViewer(stale, 'driver', current).status).toBe('ongoing');
  });
  it('does not confuse a completed ride with an expired departure when the cache predates its start', () => {
    const stale = { ...trip, isPrivate: false, status: 'upcoming', startedAt: null,
      departureDate: new Date('2000-01-01'), canReprogram: true } as SanitizedTrip;
    const current = { ...stale, status: 'completed', startedAt: new Date('2000-01-01T09:00:00Z') } as SanitizedTrip;
    expect(tripResponseForViewer(stale, 'outsider', current).isExpired).toBe(false);
    expect(tripResponseForViewer(stale, 'driver', current)).toMatchObject({ canReprogram: false });
    const rescheduled = { ...stale, departureDate: new Date('2099-01-01') };
    expect(tripResponseForViewer(stale, 'outsider', rescheduled).isExpired).toBe(false);
  });
});
