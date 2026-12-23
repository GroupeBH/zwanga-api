import { BookingDestinationChangesService } from './booking-destination-changes.service';
import { BookingDestinationChange, BookingDestinationChangeStatus } from './booking-destination-change.entity';
import { Booking } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { AutomaticDropoffService } from '../progression/automatic-dropoff.service';
import { AutomaticTripCompletionService } from '../progression/automatic-trip-completion.service';

const point = (lng: number, lat: number) => ({ type: 'Point' as const, coordinates: [lng, lat] });
const here = point(15.3, -4.32);
const oldDestination = point(15.32, -4.33);
const newDestination = { latitude: -4.35, longitude: 15.34 };

function setup(overrides: { booking?: Partial<Booking>; change?: Partial<BookingDestinationChange> | null; trip?: Partial<Trip>; others?: number } = {}) {
  const trip = {
    id: 'trip', driverId: 'driver', status: 'ongoing', currentLocation: here, lastLocationUpdateAt: new Date(),
    departurePoint: point(15.28, -4.31), arrivalPoint: oldDestination, pricePerSeat: 10000, ...overrides.trip,
  } as unknown as Trip;
  const booking = {
    id: 'booking', tripId: 'trip', passengerId: 'passenger', status: 'accepted', numberOfSeats: 1, pickedUp: true,
    paymentStatus: 'pending', paymentAmount: 10000, grossPaymentAmount: 10000, zwangaSubsidyAmount: 0,
    passengerDestination: 'Gombe', passengerDestinationPoint: oldDestination, trip, ...overrides.booking,
  } as unknown as Booking;
  const change = overrides.change === null ? null : {
    id: 'change', bookingId: 'booking', driverId: 'driver', status: BookingDestinationChangeStatus.PENDING_DRIVER,
    previousDestinationPoint: oldDestination, proposedDestination: 'Limete', proposedDestinationReference: null,
    proposedDestinationPoint: point(15.34, -4.35), quoteLocation: here, quoteLocationUpdatedAt: new Date(),
    previousGrossAmount: 10000, previousPassengerAmount: 10000, proposedGrossAmount: 15000, proposedPassengerAmount: 15000,
    proposedSubsidyAmount: 0, currency: 'CDF', expiresAt: new Date(Date.now() + 60_000), ...overrides.change,
  } as unknown as BookingDestinationChange;
  const saved: unknown[] = [];
  const builder = { update: () => builder, insert: () => builder, into: () => builder, values: () => builder, onConflict: () => builder,
    set: jest.fn((_: Record<string, unknown>) => builder), where: () => builder, execute: jest.fn(async () => ({})) };
  const manager = {
    findOne: jest.fn(async (entity: unknown) => entity === Booking ? booking : entity === Trip ? trip : change),
    create: (_: unknown, value: object) => ({ id: 'created', ...value }),
    save: jest.fn(async (...args: unknown[]) => { const value = args[args.length - 1]; saved.push(value); return value; }),
    createQueryBuilder: () => builder,
    query: jest.fn(async () => []),
    count: jest.fn(async () => overrides.others ?? 0),
  };
  // 4 km travelled, 6 km left to the old destination, 11 km to the new one.
  const legs = [4000, 6000, 11000];
  const googleMaps = { getDirections: jest.fn(async () => ({ routes: [{ legs: [{ distance: legs.shift() }] }] })) };
  const bookings = { invalidateManualRideCaches: jest.fn() };
  const service = new BookingDestinationChangesService(
    { findOne: jest.fn(async () => booking) } as never,
    { findOne: jest.fn(async () => null), manager } as never,
    { transaction: (work: (m: typeof manager) => unknown) => work(manager) } as never,
    googleMaps as never, bookings as never,
  );
  return { service, booking, trip, change, manager, saved, bookings, googleMaps, builder };
}
const dto = { destination: 'Limete', coordinates: newDestination };

describe('booking destination changes', () => {
  it('quotes travelled + new remaining distance at the agreed rate', async () => {
    const { service } = setup({ change: null });
    await expect(service.preview('booking', 'passenger', dto)).resolves.toMatchObject({
      currentPassengerAmount: 10000, passengerAmount: 15000, adjustmentAmount: 5000, newRouteMeters: 15000,
    });
  });
  it.each(['preview', 'request'] as const)('stale driver GPS prevents %s without routing, fare changes or writes', async operation => {
    const f = setup({ change: null, trip: { lastLocationUpdateAt: new Date(Date.now() - 91_000) } });
    await expect(f.service[operation]('booking', 'passenger', { ...dto, confirmedPassengerAmount: 15000 }))
      .rejects.toThrow('Position du conducteur non actualisée');
    expect(f.googleMaps.getDirections).not.toHaveBeenCalled(); expect(f.manager.save).not.toHaveBeenCalled();
    expect(f.booking.paymentAmount).toBe(10000);
    f.trip.lastLocationUpdateAt = new Date();
    await expect(f.service.preview('booking', 'passenger', dto)).resolves.toMatchObject({ passengerAmount: 15000 });
  });
  it('missing route points are not attributed to the driver GPS', async () => {
    const f = setup({ change: null, trip: { departurePoint: null as never } });
    await expect(f.service.preview('booking', 'passenger', dto)).rejects.toThrow('Les points de cette course');
    expect(f.googleMaps.getDirections).not.toHaveBeenCalled(); expect(f.manager.save).not.toHaveBeenCalled();
  });
  it.each(['preview', 'request'] as const)('reports a route provider outage during %s as a retryable 503, not a server error', async (operation) => {
    const { service, googleMaps, manager } = setup({ change: null });
    googleMaps.getDirections.mockRejectedValueOnce(new Error('Échec de la récupération des directions'));
    await expect(service[operation]('booking', 'passenger', { ...dto, confirmedPassengerAmount: 15000 }))
      .rejects.toMatchObject({ status: 503, response: { code: 'BOOKING_DESTINATION_ROUTE_UNAVAILABLE' } });
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('refuses a request whose confirmed amount is not the current quote', async () => {
    const { service, manager } = setup({ change: null });
    await expect(service.request('booking', 'passenger', { ...dto, confirmedPassengerAmount: 12000 }))
      .rejects.toMatchObject({ response: { code: 'BOOKING_DESTINATION_FARE_CHANGED' } });
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('records a pending request without touching the booking price', async () => {
    const { service, booking, saved } = setup({ change: null });
    const result = await service.request('booking', 'passenger', { ...dto, confirmedPassengerAmount: 15000 });
    expect(result).toMatchObject({ status: 'pending_driver', proposedPassengerAmount: 15000, previousPassengerAmount: 10000, driverId: 'driver' });
    expect(saved).toHaveLength(1);
    expect(booking.paymentAmount).toBe(10000);
  });
  it.each([
    [{ paymentStatus: 'succeeded' }], [{ paymentTransactionId: 'tx' }], [{ cashReceivedAt: new Date() }],
    [{ interruptionFareLocked: true }], [{ pickedUp: false }], [{ droppedOff: true }], [{ status: 'completed' }],
  ])('refuses a change for %o', async (state) => {
    const { service } = setup({ change: null, booking: state as never });
    await expect(service.preview('booking', 'passenger', dto)).rejects.toThrow();
  });
  it('applies destination and price only when the driver accepts', async () => {
    const { service, booking, bookings } = setup();
    await expect(service.decide('booking', 'driver', { accept: true })).resolves.toMatchObject({ status: 'accepted' });
    expect(booking).toMatchObject({ passengerDestination: 'Limete', paymentAmount: 15000, grossPaymentAmount: 15000, zwangaSubsidyAmount: 0 });
    expect(bookings.invalidateManualRideCaches).toHaveBeenCalled();
  });
  it('moves the arrival of a ride ordered by this passenger alone, so it cannot end at the previous destination', async () => {
    const { service, builder, manager } = setup({ trip: { tripRequestId: 'request', destinationReachedAt: new Date() } });
    await service.decide('booking', 'driver', { accept: true });
    expect(manager.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), ['trip-booking-creation:trip']);
    expect(builder.set.mock.calls.at(-1)?.[0]).toMatchObject({
      arrivalLocation: 'Limete', arrivalReference: null, arrivalPoint: point(15.34, -4.35),
      destinationApproachNotifiedAt: null, destinationReachedAt: null,
    });
    expect(manager.query).toHaveBeenCalledWith('UPDATE bookings SET "arrivalPrompt" = NULL WHERE id = $1', ['booking']);
    const lockedEntities = manager.findOne.mock.calls.filter(call => (call as unknown[])[1] && ((call as unknown[])[1] as any).lock).map(call => call[0]);
    expect(lockedEntities.slice(0, 2)).toEqual([Trip, Booking]);
  });

  it('replays the old arrival and its GPS passage without dropoff, then opens payment only at the new arrival', async () => {
    const h = setup({
      trip: { tripRequestId: 'request', destinationReachedAt: new Date() },
      booking: { arrivalPrompt: { id: 'old-prompt', proposedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString() } },
    });
    await h.service.decide('booking', 'driver', { accept: true });
    // Apply the actual persisted trip patch from the decision to the next GPS snapshot.
    const { updatedAt: _, ...arrivalPatch } = h.builder.set.mock.calls.at(-1)![0];
    Object.assign(h.trip, arrivalPatch);
    expect(h.booking.arrivalPrompt).toBeNull();
    const history = { getDriverLocationHistory: jest.fn().mockResolvedValue(null) };
    const dropoffRepository = { confirmDropoff: jest.fn().mockResolvedValue(true) };
    const dropoffEffects = jest.fn(async (booking: Booking) => booking);
    const dropoff = new AutomaticDropoffService(dropoffRepository as never, history as never);
    const completionRepository = {
      findAcceptedBookings: jest.fn(async () => h.booking.status === 'accepted' ? [h.booking] : []),
      recordRequestDestination: jest.fn(), completePublishedTrip: jest.fn(),
    };
    const completion = new AutomaticTripCompletionService(completionRepository as never, history as never, {} as never);
    const steps = {
      completeDropoff: jest.fn((booking: Booking, now: Date, method: string) => dropoff.completeAutomaticDropoff(booking, now, method, dropoffEffects)),
      markBoardingUncertain: jest.fn(), completePaidRequest: jest.fn().mockResolvedValue(false), afterPublishedCompletion: jest.fn(),
    };

    h.trip.currentLocation = oldDestination;
    expect(await dropoff.tryConfirmAutomaticDropoff(h.booking, dropoffEffects)).toBeNull();
    expect(await completion.tryCompleteTripAtDestination('trip', [h.booking], steps)).toEqual([]);
    // A real observed segment crosses the old destination, not the new one.
    const sample = (lng: number, ageMs: number) => ({ longitude: lng, latitude: -4.33, accuracyMeters: 5, recordedAt: new Date(Date.now() - ageMs).toISOString() });
    history.getDriverLocationHistory.mockResolvedValue({ samples: [sample(15.3195, 15_000), sample(15.3205, 5_000)] });
    h.trip.currentLocation = point(15.3205, -4.33);
    expect(await dropoff.tryConfirmAutomaticDropoff(h.booking, dropoffEffects)).toBeNull();
    expect(await completion.tryCompleteTripAtDestination('trip', [h.booking], steps)).toEqual([]);
    expect(dropoffRepository.confirmDropoff).not.toHaveBeenCalled();
    expect(dropoffEffects).not.toHaveBeenCalled();
    expect(steps.completePaidRequest).not.toHaveBeenCalled();

    h.trip.currentLocation = point(15.34, -4.35);
    expect(await dropoff.tryConfirmAutomaticDropoff(h.booking, dropoffEffects)).toBeNull();
    h.booking.passengerCurrentLocation = point(15.34, -4.35);
    h.booking.passengerLastLocationUpdateAt = new Date(0);
    expect(await dropoff.tryConfirmAutomaticDropoff(h.booking, dropoffEffects)).toBeNull();
    expect(dropoffRepository.confirmDropoff).not.toHaveBeenCalled();
    h.booking.passengerLastLocationUpdateAt = new Date();
    expect(await dropoff.tryConfirmAutomaticDropoff(h.booking, dropoffEffects)).toMatchObject({ type: 'dropoff_confirmed' });
    await completion.tryCompleteTripAtDestination('trip', [h.booking], steps);
    expect(dropoffRepository.confirmDropoff).toHaveBeenCalledTimes(1);
    expect(dropoffEffects).toHaveBeenCalledTimes(1);
    expect(steps.completePaidRequest).toHaveBeenCalledWith('trip');
    expect(h.booking.paymentAmount).toBe(15000);
    expect(h.trip.status).toBe('ongoing'); // The existing payment gate still owns completion.
  });
  it.each([
    ['a published trip', { trip: {} }],
    ['an ordered ride shared with another passenger', { trip: { tripRequestId: 'request' }, others: 1 }],
  ])('leaves the trip arrival of %s unchanged', async (_, overrides) => {
    const { service, builder } = setup(overrides as never);
    await service.decide('booking', 'driver', { accept: true });
    expect(Object.keys(builder.set.mock.calls.at(-1)?.[0] ?? {})).toEqual(['updatedAt']);
  });
  it('keeps destination and price when the driver refuses', async () => {
    const { service, booking } = setup();
    await expect(service.decide('booking', 'driver', { accept: false, reason: 'Trop loin' }))
      .resolves.toMatchObject({ status: 'rejected', rejectionReason: 'Trop loin' });
    expect(booking).toMatchObject({ passengerDestination: 'Gombe', paymentAmount: 10000 });
  });
  it('expires instead of applying a stale quote', async () => {
    const { service, booking } = setup({ change: { expiresAt: new Date(Date.now() - 1) } });
    await expect(service.decide('booking', 'driver', { accept: true })).resolves.toMatchObject({ status: 'expired' });
    expect(booking.paymentAmount).toBe(10000);
  });
  it('refuses when the booking price changed since the request', async () => {
    const { service } = setup({ booking: { paymentAmount: 9000, grossPaymentAmount: 9000 } });
    await expect(service.decide('booking', 'driver', { accept: true })).rejects.toThrow('refaire');
  });
  it('only lets the trip driver decide', async () => {
    const { service } = setup();
    await expect(service.decide('booking', 'someone-else', { accept: true })).rejects.toThrow('conducteur');
  });
});
