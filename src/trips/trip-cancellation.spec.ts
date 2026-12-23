import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { assertCancellationPaymentSupported } from '../bookings/payments/trip-cancellation-payments';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { tripCancellationNotifications } from './trip-cancellation-notifications';
import { Trip, TripStatus } from './entities/trip.entity';
import * as cancellation from './cancel-published-trip.repository';
import { TripsService } from './trips.service';
import { CacheService } from '../common/services/cache.service';

describe('published trip cancellation safety', () => {
  const trip = {
    id: 'trip',
    driverId: 'driver',
    status: TripStatus.ACTIVE,
    totalSeats: 3,
  } as Trip;
  const booking = (override: Partial<Booking> = {}) =>
    ({
      id: 'booking',
      passengerId: 'passenger',
      tripId: trip.id,
      status: BookingStatus.ACCEPTED,
      paymentMode: TripPaymentMode.CASH,
      paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
      ...override,
    }) as Booking;

  it.each([
    { paymentTransactionId: 'payment' },
    { paymentReference: 'reference' },
    { cashReceivedAt: new Date() },
    { mixedTokenQuantity: 1 },
    { mixedTokenAmount: 10 },
    { mixedPaymentAt: new Date() },
    { paymentStatus: BookingPaymentStatus.INITIATED },
    { paymentStatus: BookingPaymentStatus.SUCCEEDED },
    { paidAt: new Date() },
    {
      paymentMode: TripPaymentMode.ELECTRONIC,
      paymentStatus: BookingPaymentStatus.SUCCEEDED,
    },
  ])(
    'requires review before any write for unsupported payment %p',
    (override) => {
      expect(() =>
        assertCancellationPaymentSupported(booking(override)),
      ).toThrow(
        expect.objectContaining({
          response: expect.objectContaining({
            code: 'TRIP_CANCELLATION_PAYMENT_REVIEW_REQUIRED',
          }),
        }),
      );
    },
  );

  it.each([
    BookingPaymentStatus.NOT_REQUIRED,
    BookingPaymentStatus.PENDING,
    BookingPaymentStatus.FAILED,
  ])('permits an uncollected cash booking in %s', (paymentStatus) => {
    expect(() =>
      assertCancellationPaymentSupported(booking({ paymentStatus })),
    ).not.toThrow();
  });
  it('allows token refunds to be checked against the real ledger in the transaction', () => {
    expect(() =>
      assertCancellationPaymentSupported(
        booking({
          paymentMode: TripPaymentMode.POINTS,
          paymentStatus: BookingPaymentStatus.SUCCEEDED,
          paidAt: new Date(),
        }),
      ),
    ).not.toThrow();
  });
  it('uses stable, privacy-minimal notifications for affected bookings and the driver', () => {
    const pending = booking({ id: 'pending', status: BookingStatus.PENDING });
    const events = tripCancellationNotifications(trip, [booking(), pending]);
    expect(events).toEqual(
      tripCancellationNotifications(trip, [booking(), pending]),
    );
    expect(new Set(events.map((event) => event.eventKey)).size).toBe(3);
    expect(events.map((event) => event.userId)).toEqual([
      'passenger',
      'passenger',
      'driver',
    ]);
    expect(events[0].data).toEqual({
      type: 'booking_status',
      status: 'cancelled',
      role: 'passenger',
      bookingId: 'booking',
      tripId: 'trip',
    });
  });

  function facade() {
    const service = Object.assign(Object.create(TripsService.prototype), {
      tripRepository: {},
      walletService: { refundBookingPayment: jest.fn() },
      bookingsService: { cancel: jest.fn() },
      notificationService: { sendNotification: jest.fn() },
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logTripStateChange: jest.fn(),
      findOne: jest.fn().mockResolvedValue({ status: TripStatus.CANCELLED }),
    });
    return service;
  }
  afterEach(() => jest.restoreAllMocks());
  it('runs all state changes through one repository, then invalidates participant caches', async () => {
    const service = facade();
    const commit = jest
      .spyOn(cancellation, 'cancelPublishedTrip')
      .mockResolvedValue({
        trip,
        previousStatus: TripStatus.ACTIVE,
        bookings: [booking()],
      });
    await service.cancelTripAfterDriverAbandonment(trip, 'driver', 'test');
    const refund = commit.mock.calls[0][3];
    const manager = {} as any;
    await refund(booking(), manager);
    expect(service.walletService.refundBookingPayment).toHaveBeenCalledWith(
      booking(),
      manager,
    );
    expect(service.bookingsService.cancel).not.toHaveBeenCalled();
    expect(service.notificationService.sendNotification).not.toHaveBeenCalled();
    for (const key of [
      CacheService.getBookingKey('booking'),
      CacheService.getBookingsByPassengerKey('passenger'),
      CacheService.getBookingsByTripKey('trip'),
    ]) {
      expect(service.cacheService.del).toHaveBeenCalledWith(key);
    }
  });
  it('has no post-commit side effects on a rejected transaction', async () => {
    const service = facade();
    jest
      .spyOn(cancellation, 'cancelPublishedTrip')
      .mockRejectedValue(new Error('rollback'));
    await expect(
      service.cancelTripAfterDriverAbandonment(trip, 'driver', 'test'),
    ).rejects.toThrow('rollback');
    expect(service.bookingsService.cancel).not.toHaveBeenCalled();
    expect(service.cacheService.del).not.toHaveBeenCalled();
    expect(service.logTripStateChange).not.toHaveBeenCalled();
  });
});
