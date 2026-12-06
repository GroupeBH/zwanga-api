import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { AutomaticTripCompletionService } from './automatic-trip-completion.service';

function fixture() {
  const point = { type: 'Point', coordinates: [15, -4] };
  const trip = {
    id: 'trip',
    driverId: 'driver',
    status: TripStatus.ACTIVE,
    currentLocation: point,
    arrivalPoint: point,
    lastLocationUpdateAt: new Date(),
  } as Trip;
  const repository = {
    findTrip: jest.fn().mockResolvedValue(trip),
    findAcceptedBookings: jest.fn().mockResolvedValue([]),
    completePublishedTrip: jest.fn().mockResolvedValue(true),
    persistCompletedTrip: jest.fn().mockResolvedValue(undefined),
    recordRequestDestination: jest.fn().mockResolvedValue(undefined),
    recordDestinationApproach: jest.fn().mockResolvedValue(undefined),
  };
  const history = {
    getDriverLocationHistory: jest.fn().mockResolvedValue(null),
  };
  const boarding = {
    hasActiveBoardingCandidate: jest.fn().mockResolvedValue(false),
  };
  const steps = {
    completeDropoff: jest.fn().mockResolvedValue(null),
    markBoardingUncertain: jest.fn().mockResolvedValue(null),
    completePaidRequest: jest.fn().mockResolvedValue(false),
    afterPublishedCompletion: jest.fn().mockResolvedValue(null),
  };
  return {
    trip,
    repository,
    history,
    boarding,
    steps,
    service: new AutomaticTripCompletionService(
      repository,
      history as any,
      boarding as any,
    ),
  };
}

describe('automatic trip destination completion', () => {
  it('keeps request-origin completion behind the existing payment gate', async () => {
    const h = fixture();
    h.trip.tripRequestId = 'request';
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [], h.steps),
    ).toEqual([]);
    expect(h.steps.completePaidRequest).toHaveBeenCalledWith('trip');
    expect(h.repository.completePublishedTrip).not.toHaveBeenCalled();
    expect(h.steps.afterPublishedCompletion).not.toHaveBeenCalled();
    expect(h.trip.status).toBe(TripStatus.ACTIVE);
  });

  it('requires the winning published-trip write before persistence, rewards and revenue notification', async () => {
    const h = fixture();
    h.repository.completePublishedTrip.mockResolvedValue(false);
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [], h.steps),
    ).toEqual([]);
    expect(h.repository.persistCompletedTrip).not.toHaveBeenCalled();
    expect(h.steps.afterPublishedCompletion).not.toHaveBeenCalled();
    expect(h.trip.status).toBe(TripStatus.ACTIVE);
  });

  it('preserves the published completion event and the existing persistence-before-effects sequence', async () => {
    const h = fixture(),
      order: string[] = [];
    h.repository.completePublishedTrip.mockImplementation(async () => {
      order.push('write');
      return true;
    });
    h.repository.persistCompletedTrip.mockImplementation(async () => {
      order.push('save');
    });
    h.steps.afterPublishedCompletion.mockImplementation(async () => {
      order.push('effects');
      return null;
    });
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [], h.steps),
    ).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_destination',
        tripId: 'trip',
      }),
    ]);
    expect(order).toEqual(['write', 'save', 'effects']);
  });

  it('uses fresh accepted bookings to block completion even if the initial snapshot is empty', async () => {
    const h = fixture();
    h.repository.findAcceptedBookings.mockResolvedValue([
      { status: BookingStatus.ACCEPTED, droppedOff: false },
    ]);
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [], h.steps),
    ).toEqual([]);
    expect(h.repository.completePublishedTrip).not.toHaveBeenCalled();
    expect(h.steps.completePaidRequest).not.toHaveBeenCalled();
  });

  it('allows neither trip closure nor absence inference while a boarding candidate remains active', async () => {
    const h = fixture();
    h.boarding.hasActiveBoardingCandidate.mockResolvedValue(true);
    const booking = {
      id: 'booking',
      trip: h.trip,
      status: BookingStatus.NO_SHOW,
      pickedUp: false,
    } as Booking;
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [booking], h.steps),
    ).toEqual([]);
    expect(h.repository.completePublishedTrip).not.toHaveBeenCalled();
    expect(h.steps.markBoardingUncertain).not.toHaveBeenCalled();
  });

  it('separates boarded dropoff from unproven boarding, without paying the latter', async () => {
    const h = fixture();
    const boarded = {
      id: 'boarded',
      trip: h.trip,
      status: BookingStatus.ACCEPTED,
      pickedUp: true,
    } as Booking;
    const unproven = {
      id: 'unproven',
      trip: h.trip,
      status: BookingStatus.ACCEPTED,
      pickedUp: false,
    } as Booking;
    await h.service.tryCompleteTripAtDestination(
      'trip',
      [boarded, unproven],
      h.steps,
    );
    expect(h.steps.completeDropoff).toHaveBeenCalledTimes(1);
    expect(h.steps.completeDropoff).toHaveBeenCalledWith(
      boarded,
      expect.any(Date),
      'automatic_trip_destination',
    );
    expect(h.steps.markBoardingUncertain).toHaveBeenCalledWith(
      unproven,
      h.trip,
      expect.any(Date),
    );
  });

  it('rejects stale driver coordinates before completing bookings or trips', async () => {
    const h = fixture();
    h.trip.lastLocationUpdateAt = new Date(0);
    expect(
      await h.service.tryCompleteTripAtDestination('trip', [], h.steps),
    ).toEqual([]);
    expect(h.repository.findAcceptedBookings).not.toHaveBeenCalled();
    expect(h.repository.completePublishedTrip).not.toHaveBeenCalled();
  });

  it.each([null, 'request'])('does not drop a passenger at the common arrival after their destination changes (request=%s)', async (tripRequestId) => {
    const h = fixture();
    h.trip.tripRequestId = tripRequestId;
    const changed = {
      id: 'changed', trip: h.trip, tripId: h.trip.id,
      status: BookingStatus.ACCEPTED, pickedUp: true, droppedOff: false,
      passengerDestinationPoint: { type: 'Point', coordinates: [15.01, -4] },
    } as Booking;
    const unchanged = {
      id: 'unchanged', trip: h.trip, tripId: h.trip.id,
      status: BookingStatus.ACCEPTED, pickedUp: true, droppedOff: false,
      passengerDestinationPoint: h.trip.arrivalPoint,
    } as Booking;
    h.repository.findAcceptedBookings.mockResolvedValue([changed]);

    expect(await h.service.tryCompleteTripAtDestination('trip', [changed, unchanged], h.steps)).toEqual([]);
    expect(h.steps.completeDropoff).toHaveBeenCalledTimes(1);
    expect(h.steps.completeDropoff).toHaveBeenCalledWith(unchanged, expect.any(Date), 'automatic_trip_destination');
    expect(h.repository.completePublishedTrip).not.toHaveBeenCalled();
    expect(h.steps.completePaidRequest).not.toHaveBeenCalled();
    expect(changed.droppedOff).toBe(false);
  });

  it('still accepts an observed GPS passage at the individual destination before reaching the common arrival', async () => {
    const h = fixture();
    const passengerDestinationPoint = { type: 'Point' as const, coordinates: [15.001, -4] };
    const booking = {
      id: 'booking', trip: h.trip, tripId: h.trip.id,
      status: BookingStatus.ACCEPTED, pickedUp: true, passengerDestinationPoint,
    } as Booking;
    const sample = (longitude: number, ageMs: number) => ({
      longitude, latitude: -4, accuracyMeters: 5, recordedAt: new Date(Date.now() - ageMs).toISOString(),
    });
    h.history.getDriverLocationHistory.mockResolvedValue({ samples: [sample(15.0015, 15_000), sample(15.0005, 5_000)] });
    await h.service.tryCompleteTripAtDestination('trip', [booking], h.steps);
    expect(h.steps.completeDropoff).toHaveBeenCalledWith(booking, expect.any(Date), 'automatic_trip_destination');
  });
});
