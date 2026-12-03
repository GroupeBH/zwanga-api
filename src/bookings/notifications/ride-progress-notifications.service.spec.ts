import { Booking } from '../entities/booking.entity';
import { RideProgressNotificationsService } from './ride-progress-notifications.service';

describe('ride notification contracts', () => {
  function fixture() {
    const passenger = {
      id: 'passenger',
      fcmToken: 'test-passenger-token',
      firstName: 'Test',
      lastName: 'Passager',
    };
    const driver = {
      id: 'driver',
      fcmToken: 'test-driver-token',
      firstName: 'Test',
    };
    const booking = {
      id: 'booking',
      tripId: 'trip',
      passengerId: 'passenger',
      passenger,
      passengerDestination: 'Arrêt',
      trip: {
        id: 'trip',
        driverId: 'driver',
        driver,
        departureLocation: 'Départ',
        arrivalLocation: 'Arrivée',
      },
    } as Booking;
    const repository = {
      findRecipient: jest.fn(async (id) =>
        id === 'driver' ? driver : passenger,
      ),
      findPassengerName: jest.fn().mockResolvedValue(passenger),
      findProximityBooking: jest.fn().mockResolvedValue(booking),
    };
    const notification = {
      sendNotification: jest.fn().mockResolvedValue(true),
    };
    return {
      service: new RideProgressNotificationsService(
        repository as any,
        notification as any,
      ),
      repository,
      notification,
      booking,
    };
  }
  it.each([
    'automatic_gps',
    'manual_driver_confirmation',
    'manual_passenger_near_destination',
  ])(
    'preserves recipient IDs and the mobile arrival contract for %s',
    async (method) => {
      const f = fixture();
      f.booking.dropoffDetectionMethod = method;
      await f.service.notifyPassengerAboutAutomaticDropoffConfirmation(
        f.booking,
      );
      await f.service.notifyDriverAboutAutomaticDropoffConfirmation(f.booking);
      const calls = f.notification.sendNotification.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[0][0]).toBe('test-passenger-token');
      expect(calls[0][3]).toEqual({
        type: 'dropoff_confirmed_automatically',
        bookingId: 'booking',
        tripId: 'trip',
      });
      expect(calls[0][4]).toBe('passenger');
      expect(calls[1][3]).toEqual({
        type: 'dropoff_confirmed_automatically',
        bookingId: 'booking',
        tripId: 'trip',
        passengerId: 'passenger',
        role: 'driver',
      });
      expect(calls[1][4]).toBe('driver');
      expect(calls[0][2]).toContain(
        method === 'manual_driver_confirmation'
          ? 'par le conducteur'
          : method === 'manual_passenger_near_destination'
            ? 'avec votre accord'
            : 'par GPS',
      );
      expect(JSON.stringify(calls.map((c) => c[3]))).not.toContain('token');
    },
  );
  it('keeps manual and GPS pickup notifications distinct', async () => {
    const f = fixture();
    f.booking.pickupDetectionMethod = 'manual_driver_confirmation';
    await f.service.notifyPassengerAboutAutomaticPickupConfirmation(f.booking);
    await f.service.notifyDriverAboutAutomaticPickupConfirmation(f.booking);
    await f.service.notifyPassengerAboutPickupConfirmation(f.booking);
    await f.service.notifyDriverAboutPickupConfirmation(f.booking);
    expect(
      f.notification.sendNotification.mock.calls.map((c) => c[3].type),
    ).toEqual([
      'pickup_confirmed_automatically',
      'pickup_confirmed_automatically',
      'pickup_confirmed_by_driver',
      'pickup_confirmed_by_passenger',
    ]);
    expect(f.notification.sendNotification.mock.calls[0][2]).toContain(
      'par le conducteur',
    );
  });
  it('notifies only the two concerned users about proximity, passenger first', async () => {
    const f = fixture();
    await f.service.notifyDestinationProximity(f.booking, 450);
    expect(f.repository.findProximityBooking).toHaveBeenCalledWith('booking');
    const calls = f.notification.sendNotification.mock.calls;
    expect(calls.map((c) => c[4])).toEqual(['passenger', 'driver']);
    expect(calls.map((c) => c[3].type)).toEqual([
      'destination_proximity',
      'passenger_destination_proximity',
    ]);
    expect(calls[0][3]).toMatchObject({
      distanceMeters: 450,
      destination: 'Arrêt',
      bookingId: 'booking',
    });
  });
  it('keeps no-show and uncertain boarding alerts passenger-only', async () => {
    const f = fixture();
    await f.service.notifyPassengerAboutAutomaticNoShow(f.booking);
    await f.service.notifyPassengerAboutAutomaticBoardingUncertain(f.booking);
    expect(f.repository.findRecipient).not.toHaveBeenCalled();
    const calls = f.notification.sendNotification.mock.calls;
    expect(calls.map((c) => c[4])).toEqual(['passenger', 'passenger']);
    expect(calls[0][3]).toMatchObject({
      type: 'passenger_no_show',
      distanceMeters: 150,
      keepLocationActive: true,
    });
    expect(calls[1][3].type).toBe('passenger_boarding_uncertain');
  });
  it('retains missing-token and transport-error behavior without undoing a confirmation', async () => {
    const f = fixture();
    f.repository.findRecipient.mockResolvedValueOnce(null as any);
    await f.service.notifyDriverAboutAutomaticPickupConfirmation(f.booking);
    expect(f.notification.sendNotification).not.toHaveBeenCalled();
    f.notification.sendNotification.mockRejectedValueOnce(
      new Error('unavailable'),
    );
    await expect(
      f.service.notifyPassengerAboutAutomaticPickupConfirmation(f.booking),
    ).resolves.toBeUndefined();
    expect(f.notification.sendNotification).toHaveBeenCalledTimes(1);
  });
});
