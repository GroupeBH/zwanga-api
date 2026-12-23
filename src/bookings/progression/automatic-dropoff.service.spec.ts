import { AutomaticDropoffService } from './automatic-dropoff.service';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';

function fixture() {
  const now = new Date();
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
    pickedUp: true,
    pickedUpAt: new Date(now.getTime() - 60_000),
    droppedOff: false,
    passengerCurrentLocation: { type: 'Point', coordinates: [15, -4] },
    passengerLastLocationUpdateAt: now,
    trip: {
      status: TripStatus.ACTIVE,
      currentLocation: { type: 'Point', coordinates: [15, -4] },
      arrivalPoint: { type: 'Point', coordinates: [15, -4] },
      lastLocationUpdateAt: now,
    },
  } as Booking;
  const repository = {
    findBookings: jest.fn(),
    enqueue: jest.fn(),
    confirmDropoff: jest.fn().mockResolvedValue(true),
  };
  const history = {
    getDriverLocationHistory: jest.fn().mockResolvedValue(null),
    getPassengerLocationHistory: jest.fn().mockResolvedValue(null),
  };
  const assistance = { observe: jest.fn().mockResolvedValue(undefined) };
  const effects = jest.fn(async (value: Booking) => value);
  return {
    now,
    booking,
    repository,
    history,
    assistance,
    effects,
    service: new AutomaticDropoffService(
      repository,
      history as any,
      assistance as any,
    ),
  };
}

describe('automatic dropoff use case', () => {
  it('confirms concordant GPS arrival, with effects only after the write', async () => {
    const h = fixture();
    let release!: (value: boolean) => void;
    h.repository.confirmDropoff.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    const pending = h.service.tryConfirmAutomaticDropoff(h.booking, h.effects);
    await Promise.resolve();
    expect(h.effects).not.toHaveBeenCalled();
    expect(h.booking.droppedOff).toBe(false);
    release(true);
    expect(await pending).toMatchObject({
      type: 'dropoff_confirmed',
      bookingId: 'booking',
      tripId: 'trip',
      passengerId: 'passenger',
      detectionMethod: 'automatic_driver_destination',
    });
    expect(h.effects).toHaveBeenCalledTimes(1);
    expect(h.effects).toHaveBeenCalledWith(
      expect.objectContaining({
        status: BookingStatus.COMPLETED,
        droppedOff: true,
      }),
    );
    expect(h.assistance.observe).not.toHaveBeenCalled();
  });

  it('does not mutate a stale snapshot or run effects when another action wins the conditional write', async () => {
    const h = fixture();
    h.repository.confirmDropoff.mockResolvedValue(false);
    const before = { ...h.booking };
    expect(
      await h.service.tryConfirmAutomaticDropoff(h.booking, h.effects),
    ).toBeNull();
    expect(h.booking).toEqual(before);
    expect(h.effects).not.toHaveBeenCalled();
  });

  it('propagates SQL failure without mutating the snapshot or sending effects', async () => {
    const h = fixture();
    h.repository.confirmDropoff.mockRejectedValue(new Error('write failed'));
    await expect(
      h.service.tryConfirmAutomaticDropoff(h.booking, h.effects),
    ).rejects.toThrow('write failed');
    expect(h.booking.status).toBe(BookingStatus.ACCEPTED);
    expect(h.effects).not.toHaveBeenCalled();
  });

  it('preserves existing timestamps and detection evidence in the conditional patch', async () => {
    const h = fixture();
    h.booking.passengerDestinationApproachNotifiedAt = new Date(1);
    h.booking.dropoffDetectionMethod = 'existing_evidence';
    await h.service.completeAutomaticDropoff(
      h.booking,
      h.now,
      'automatic_driver_destination',
      h.effects,
    );
    expect(h.repository.confirmDropoff).toHaveBeenCalledWith(h.booking, {
      pickedUp: true,
      pickedUpAt: h.booking.pickedUpAt,
      passengerDestinationApproachNotifiedAt: new Date(1),
      droppedOff: true,
      droppedOffAt: h.now,
      dropoffDetectionMethod: 'existing_evidence',
      status: BookingStatus.COMPLETED,
    }, null);
  });

  it.each([
    'notBoarded',
    'cancelled',
    'inactive',
    'alreadyDropped',
    'staleDriver',
    'missingPassenger',
    'distantPassenger',
    'stalePassenger',
  ] as const)('does not complete for %s', async (reason) => {
    const h = fixture();
    if (reason === 'notBoarded') {
      h.booking.pickedUp = false;
      h.booking.pickedUpAt = null;
    }
    if (reason === 'cancelled') h.booking.status = BookingStatus.CANCELLED;
    if (reason === 'inactive') h.booking.trip.status = TripStatus.COMPLETED;
    if (reason === 'alreadyDropped') h.booking.droppedOff = true;
    if (reason === 'staleDriver')
      h.booking.trip.lastLocationUpdateAt = new Date(0);
    if (reason === 'missingPassenger') h.booking.passengerCurrentLocation = null;
    if (reason === 'distantPassenger') h.booking.passengerCurrentLocation = { type: 'Point', coordinates: [15.1, -4] };
    if (reason === 'stalePassenger') h.booking.passengerLastLocationUpdateAt = new Date(0);
    expect(
      await h.service.tryConfirmAutomaticDropoff(h.booking, h.effects),
    ).toBeNull();
    expect(h.repository.confirmDropoff).not.toHaveBeenCalled();
    expect(h.effects).not.toHaveBeenCalled();
  });

  it('uses the passenger destination instead of the published trip destination', async () => {
    const h = fixture();
    h.booking.passengerDestinationPoint = {
      type: 'Point',
      coordinates: [15.01, -4],
    };
    expect(
      await h.service.tryConfirmAutomaticDropoff(h.booking, h.effects),
    ).toBeNull();
    expect(h.repository.confirmDropoff).not.toHaveBeenCalled();
    expect(h.assistance.observe).toHaveBeenCalledWith(h.booking, null);
  });

  it.each(['moving', 'stopped', 'badAccuracy', 'beforeBoarding', 'guest', 'partialPickup'] as const)(
    'intermediate automatic exit requires evidence of a stop, case %s', async reason => {
      const h = fixture();
      h.booking.passengerDestinationPoint = h.booking.trip.currentLocation;
      h.booking.trip.arrivalPoint = { type: 'Point', coordinates: [15.01, -4] };
      if (reason === 'guest') h.booking.isGuestRide = true;
      if (reason === 'partialPickup') {
        h.booking.pickedUp = false;
        h.booking.pickedUpConfirmedByPassenger = true;
      }
      if (reason === 'beforeBoarding') h.booking.pickedUpAt = h.now;
      const samples = [6000, 1000].map(age => ({
        latitude: -4, longitude: 15, recordedAt: new Date(h.now.getTime() - age).toISOString(),
        accuracyMeters: reason === 'badAccuracy' ? 65 : 5,
        speedMetersPerSecond: reason === 'moving' ? 10 : 0,
      }));
      h.history.getDriverLocationHistory.mockResolvedValue({ samples });
      const result = await h.service.tryConfirmAutomaticDropoff(h.booking, h.effects);
      expect(Boolean(result)).toBe(reason === 'stopped');
      expect(h.effects).toHaveBeenCalledTimes(reason === 'stopped' ? 1 : 0);
    },
  );

  it('cannot turn an intermediate drive-by into a dropoff during trip-wide completion', async () => {
    const h = fixture();
    h.booking.passengerDestinationPoint = h.booking.trip.currentLocation;
    h.booking.trip.arrivalPoint = { type: 'Point', coordinates: [15.001, -4] };
    expect(await h.service.tryConfirmAutomaticDropoff(h.booking, h.effects)).toBeNull();
    h.booking.trip.currentLocation = h.booking.trip.arrivalPoint;
    expect(await h.service.completeAutomaticDropoff(
      h.booking, h.now, 'automatic_trip_destination', h.effects,
    )).toBeNull();
    expect(h.repository.confirmDropoff).not.toHaveBeenCalled();
    expect(h.effects).not.toHaveBeenCalled();
  });

  it('propagates follow-up failure instead of announcing a successful event', async () => {
    const h = fixture();
    h.effects.mockRejectedValueOnce(new Error('settlement unavailable'));
    await expect(
      h.service.tryConfirmAutomaticDropoff(h.booking, h.effects),
    ).rejects.toThrow('settlement unavailable');
    expect(h.repository.confirmDropoff).toHaveBeenCalledTimes(1);
    expect(h.booking.status).toBe(BookingStatus.COMPLETED);
  });
});
