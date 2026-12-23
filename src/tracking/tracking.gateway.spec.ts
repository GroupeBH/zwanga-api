import { GuestRideEvents } from '../ride-declarations/guest-ride-events';
import { TrackingGateway } from './tracking.gateway';

describe('TrackingGateway boarding detection recovery', () => {
  const createClient = () =>
    ({
      data: { userId: 'passenger-1' },
      join: jest.fn(),
      leave: jest.fn(),
      emit: jest.fn(),
    }) as any;

  let tripsService: {
    ensureUserCanTrackTrip: jest.Mock;
    updateDriverLocation: jest.Mock;
  };
  let bookingsService: {
    queueAutomaticRideProgressForTrip: jest.Mock;
    evaluateAutomaticRideProgressForTrip: jest.Mock;
    updatePassengerLocation: jest.Mock;
  };
  let gateway: TrackingGateway;
  const guestEvents = new GuestRideEvents();

  beforeEach(() => {
    tripsService = {
      ensureUserCanTrackTrip: jest.fn().mockResolvedValue({ isDriver: false }),
      updateDriverLocation: jest.fn(),
    };
    bookingsService = {
      queueAutomaticRideProgressForTrip: jest.fn().mockResolvedValue(undefined),
      evaluateAutomaticRideProgressForTrip: jest.fn().mockResolvedValue({
        tripId: 'trip-1',
        events: [],
      }),
      updatePassengerLocation: jest.fn(),
    };
    gateway = new TrackingGateway(
      tripsService as any,
      bookingsService as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      guestEvents,
    );
  });

  it('ends the booking subscription at dropoff without disconnecting the other passengers', async () => {
    const client = createClient(), socketsLeave = jest.fn(), emit = jest.fn();
    gateway.server = { to: () => ({ emit }), in: jest.fn(() => ({ socketsLeave })) } as any;
    tripsService.ensureUserCanTrackTrip.mockResolvedValue({ isDriver: false, bookingId: 'b1' });
    await gateway.handleJoinTrip(client, { tripId: 'trip-1' });
    expect(client.join).toHaveBeenCalledWith('tracking-booking:trip-1:b1');
    gateway.publishAutomaticProgress({ tripId: 'trip-1', events: [{ type: 'dropoff_confirmed', bookingId: 'b1' }] } as any);
    expect(gateway.server.in).toHaveBeenCalledWith('tracking-booking:trip-1:b1');
    expect(socketsLeave).toHaveBeenCalledWith(['trip:trip-1', 'tracking-booking:trip-1:b1']);
  });

  it('sends manual confirmations to the organizer room and stops at dropoff', () => {
    const socketsLeave = jest.fn(), emit = jest.fn();
    gateway.server = { to: jest.fn(() => ({ emit })), in: jest.fn(() => ({ socketsLeave })) } as any;
    guestEvents.confirmed('trip', 'first', 'pickup');
    expect(gateway.server.to).toHaveBeenCalledWith('tracking-booking:trip:first');
    expect(socketsLeave).not.toHaveBeenCalled();
    guestEvents.confirmed('trip', 'first', 'dropoff');
    expect(emit).toHaveBeenLastCalledWith('booking_auto_progress', { tripId: 'trip',
      events: [{ bookingId: 'first', tripId: 'trip', type: 'dropoff_confirmed' }] });
    expect(socketsLeave).toHaveBeenCalledWith(['trip:trip', 'tracking-booking:trip:first']);
    gateway.onModuleDestroy();
    guestEvents.confirmed('trip', 'first', 'dropoff');
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('queues progress on reconnect and broadcasts only committed worker events', async () => {
    const client = createClient();
    await gateway.handleJoinTrip(client, { tripId: 'trip-1' });

    expect(tripsService.ensureUserCanTrackTrip).toHaveBeenCalledWith(
      'trip-1',
      'passenger-1',
    );
    expect(client.join).toHaveBeenCalledWith('trip:trip-1');
    expect(client.join).toHaveBeenCalledTimes(1);
    expect(bookingsService.queueAutomaticRideProgressForTrip).toHaveBeenCalledWith('trip-1');
    expect(bookingsService.evaluateAutomaticRideProgressForTrip).not.toHaveBeenCalled();
    expect(client.emit).not.toHaveBeenCalledWith('booking_auto_progress', expect.anything());
    const emit = jest.fn();
    gateway.server = { to: jest.fn(() => ({ emit })) } as any;
    const progress = { tripId: 'trip-1', events: [{ type: 'pickup_confirmed' }] } as any;
    gateway.publishAutomaticProgress(progress);
    expect(gateway.server.to).toHaveBeenCalledWith('trip:trip-1');
    expect(emit).toHaveBeenCalledWith('booking_auto_progress', progress);
  });

  it('grants the private GPS room only to the verified driver and leaves both rooms', async () => {
    const client = createClient();
    tripsService.ensureUserCanTrackTrip.mockResolvedValue({ isDriver: true });
    await gateway.handleJoinTrip(client, { tripId: 'trip-1' });
    expect(client.join).toHaveBeenCalledWith('trip-driver:trip-1');
    await gateway.handleLeaveTrip(client, { tripId: 'trip-1' });
    expect(client.leave).toHaveBeenCalledWith('trip-driver:trip-1');
    expect(client.leave).toHaveBeenCalledWith('trip:trip-1');
  });

  it('re-evaluates explicitly on foreground resume without emitting an empty duplicate event', async () => {
    const client = createClient();

    await gateway.handleResumeBoardingDetection(client, { tripId: 'trip-1' });

    expect(tripsService.ensureUserCanTrackTrip).toHaveBeenCalledWith(
      'trip-1',
      'passenger-1',
    );
    expect(bookingsService.queueAutomaticRideProgressForTrip).toHaveBeenCalledWith('trip-1');
    expect(bookingsService.evaluateAutomaticRideProgressForTrip).not.toHaveBeenCalled();
    expect(client.emit).not.toHaveBeenCalledWith(
      'booking_auto_progress',
      expect.anything(),
    );
  });

  it('forwards GPS quality and device timestamps from Socket.IO to the backend authority', async () => {
    const client = createClient();
    const roomEmit = jest.fn();
    (gateway as any).server = {
      to: jest.fn(() => ({ emit: roomEmit })),
    };
    tripsService.updateDriverLocation.mockResolvedValue({
      tripId: 'trip-1',
      coordinates: [15.3, -4.3],
    });

    await gateway.handleDriverLocationUpdate(client, {
      tripId: 'trip-1',
      coordinates: [15.3, -4.3],
      accuracy: 7,
      speed: 4.2,
      heading: 91,
      recordedAt: '2026-08-06T12:00:00.000Z',
    });

    expect(tripsService.updateDriverLocation).toHaveBeenCalledWith(
      'passenger-1',
      'trip-1',
      [15.3, -4.3],
      {
        accuracyMeters: 7,
        speedMetersPerSecond: 4.2,
        headingDegrees: 91,
        recordedAt: '2026-08-06T12:00:00.000Z',
      },
    );
  });
});
