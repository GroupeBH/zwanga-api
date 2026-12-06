import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { RideAwarenessService } from './ride-awareness.service';

describe('ride awareness without boarding or payment effects', () => {
  const now = new Date('2026-12-01T10:00:00Z');
  const point = { type: 'Point', coordinates: [15.3, -4.3] };
  const makeBooking = () =>
    ({
      id: 'booking',
      tripId: 'trip',
      passengerId: 'passenger',
      status: BookingStatus.ACCEPTED,
      pickedUp: true,
      droppedOff: false,
      passengerDestinationPoint: point,
      passengerOriginPoint: point,
      passengerCurrentLocation: point,
      passengerLastLocationUpdateAt: now,
      passengerDestinationApproachNotifiedAt: null,
      trip: {
        id: 'trip',
        status: TripStatus.ACTIVE,
        currentLocation: point,
        lastLocationUpdateAt: now,
      },
    }) as Booking;
  const fixture = () => {
    const repository = {
      claimDestinationApproach: jest.fn().mockResolvedValue(true),
      findPassengerBooking: jest.fn().mockResolvedValue(makeBooking()),
    };
    const service = new RideAwarenessService(repository as any, {} as any);
    return { repository, service };
  };
  beforeEach(() => jest.useFakeTimers({ now }));
  afterEach(() => jest.useRealTimers());

  it.each([false, true])(
    'emits the 40 m event only after a successful conditional write: %s',
    async (won) => {
      const { repository, service } = fixture();
      const booking = makeBooking();
      let complete!: (result: boolean) => void;
      repository.claimDestinationApproach.mockReturnValue(
        new Promise((resolve) => {
          complete = resolve;
        }),
      );
      const pending = service.detectPassengerDestinationAwarenessEvent(booking);
      expect(booking.passengerDestinationApproachNotifiedAt).toBeNull();
      complete(won);
      const event = await pending;
      expect(event).toEqual(
        won
          ? expect.objectContaining({
              type: 'passenger_near_destination',
              distanceMeters: 0,
            })
          : null,
      );
      expect(booking.passengerDestinationApproachNotifiedAt).toEqual(
        won ? now : null,
      );
      expect(booking.status).toBe(BookingStatus.ACCEPTED);
      expect(booking.droppedOff).toBe(false);
    },
  );
  it('does not mutate the GPS snapshot when SQL fails', async () => {
    const { repository, service } = fixture();
    repository.claimDestinationApproach.mockRejectedValue(
      new Error('unavailable'),
    );
    const booking = makeBooking();
    await expect(
      service.detectPassengerDestinationAwarenessEvent(booking),
    ).rejects.toThrow('unavailable');
    expect(booking.passengerDestinationApproachNotifiedAt).toBeNull();
  });
  it.each([
    'before-boarding',
    'after-dropoff',
    'inactive',
    'stale-gps',
    'already-notified',
  ])('skips destination observation: %s', async (reason) => {
    const { repository, service } = fixture();
    const booking = makeBooking();
    if (reason === 'before-boarding') booking.pickedUp = false;
    if (reason === 'after-dropoff') booking.droppedOff = true;
    if (reason === 'inactive') booking.trip.status = TripStatus.CANCELLED;
    if (reason === 'stale-gps')
      booking.trip.lastLocationUpdateAt = new Date(now.getTime() - 120000);
    if (reason === 'already-notified')
      booking.passengerDestinationApproachNotifiedAt = now;
    expect(
      await service.detectPassengerDestinationAwarenessEvent(booking),
    ).toBeNull();
    expect(repository.claimDestinationApproach).not.toHaveBeenCalled();
  });
  it('retains pickup thresholds and the ten-minute waiting signal without any write', () => {
    const { service, repository } = fixture();
    const booking = makeBooking();
    booking.pickedUp = false;
    const events = service.detectPickupAwarenessEvents(booking);
    expect(events).toEqual([
      expect.objectContaining({
        type: 'driver_arrived_pickup',
        distanceMeters: 0,
        pickupWaitSeconds: 600,
        expiresAt: '2026-12-01T10:10:00.000Z',
      }),
      expect.objectContaining({ type: 'parties_nearby', distanceMeters: 0 }),
    ]);
    expect(repository.claimDestinationApproach).not.toHaveBeenCalled();
    expect(booking.pickedUp).toBe(false);
  });
  it('scopes a passenger signal to its owner, then enforces active accepted unboarded state', async () => {
    const { service, repository } = fixture();
    repository.findPassengerBooking.mockResolvedValueOnce(null);
    await expect(
      service.buildPassengerPickupSignal('other', 'booking'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.findPassengerBooking).toHaveBeenCalledWith(
      'booking',
      'other',
    );
    await expect(
      service.buildPassengerPickupSignal('passenger', 'booking'),
    ).rejects.toBeInstanceOf(BadRequestException);
    const booking = makeBooking();
    booking.pickedUp = false;
    repository.findPassengerBooking.mockResolvedValue(booking);
    expect(
      await service.buildPassengerPickupSignal('passenger', 'booking'),
    ).toMatchObject({
      type: 'passenger_ready_pickup',
      passengerId: 'passenger',
    });
    booking.trip.status = TripStatus.CANCELLED;
    await expect(
      service.buildPassengerPickupSignal('passenger', 'booking'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
