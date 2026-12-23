import { BookingsService } from './bookings.service';
import { Booking, BookingPaymentStatus, BookingStatus } from './entities/booking.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { Trip, TripStatus } from '../trips/entities/trip.entity';

const origin = { type: 'Point', coordinates: [15.3, -4.3] };
const destination = { type: 'Point', coordinates: [15.4, -4.4] };
const location = { type: 'Point', coordinates: [15.32, -4.32] };

function fixture(original = 10000, passenger = original, travelled = 5000) {
  const service: any = Object.create(BookingsService.prototype);
  const booking: any = { id: 'booking', passengerId: 'passenger', tripId: 'trip',
    numberOfSeats: 2, status: BookingStatus.ACCEPTED, pickedUp: true, pickedUpConfirmedByPassenger: true,
    grossPaymentAmount: original, paymentAmount: passenger, paymentCurrency: 'CDF',
    paymentMode: TripPaymentMode.CASH, paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
    passengerOriginPoint: origin, passengerDestinationPoint: destination,
    trip: { id: 'trip', totalSeats: 4, availableSeats: 1, driverId: 'driver', status: TripStatus.ACTIVE, departurePoint: origin, arrivalPoint: destination,
      currentLocation: location, lastLocationUpdateAt: new Date(), pricePerSeat: 99999 } };
  service.bookingRepository = { findOne: jest.fn(async () => booking), save: jest.fn(async value => value) };
  service.calculateRouteDistanceMeters = jest.fn(async (_from, to) => to === destination ? 25000 : travelled);
  service.saveBookingWithFirstTripSubsidyRaceFallback = jest.fn(async value => value);
  service.walletService = { creditBookingFareAdjustment: jest.fn() };
  service.settlePaymentAfterArrival = jest.fn(async value => value);
  service.touchTripInteraction = jest.fn();
  service.invalidateBookingCaches = jest.fn();
  service.cacheService = { del: jest.fn() };
  const request = { id: 'request', requestedLocation: origin, status: 'pending' };
  service.passengerTripInterruptionRepository = {
    findOne: jest.fn(async () => request.status === 'pending' ? request : null),
  };
  service.notifyPassengerAboutPassengerInterruptionDecision = jest.fn();
  service.findOne = jest.fn(async () => booking);
  const update = jest.fn();
  const sum = jest.fn().mockResolvedValue(1); // One other passenger remains.
  service.dataSource = { transaction: async work => work({ query: jest.fn(), update, sum,
    findOne: async entity => entity === Booking ? booking : entity === Trip ? booking.trip : request,
    save: async (_entity, value) => value }) };
  return { service, booking, sum, update };
}

describe('passenger emergency dropoff pricing', () => {
  it.each([TripPaymentMode.CASH, TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS])('driver confirmation returns the reduced fare and preserves the chosen %s payment', async mode => {
    const { service, booking, update, sum } = fixture();
    booking.paymentMode = mode;
    booking.paymentStatus = mode === TripPaymentMode.CASH ? BookingPaymentStatus.NOT_REQUIRED : BookingPaymentStatus.PENDING;
    const result = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(sum).toHaveBeenCalledWith(Booking, 'numberOfSeats', { tripId: 'trip', status: BookingStatus.ACCEPTED });
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(Trip, 'trip', { availableSeats: 3 });
    expect(booking.trip.availableSeats).toBe(3);
    expect(service.cacheService.del).toHaveBeenCalledTimes(1);
    expect(service.calculateRouteDistanceMeters).toHaveBeenCalledWith(origin, location, expect.any(String));
    expect(result).toMatchObject({ paymentAmount: 2000, status: BookingStatus.COMPLETED,
      interruptionFareLocked: true, plannedDistanceMeters: 25000, travelledDistanceMeters: 5000,
      paymentMode: mode });
    // An interrupted/completed booking is payable even away from the original destination.
    if (mode === TripPaymentMode.ELECTRONIC) expect(() => service.ensureBookingCanBePaid(result)).not.toThrow();
    expect(service.notifyPassengerAboutPassengerInterruptionDecision).toHaveBeenCalledWith(booking, true);
  });

  it.each([
    [10000, 10000, 5000, 2000],
    [5000, 5000, 5000, 1500],
    [1000, 1000, 5000, 1000],
    [10000, 4000, 5000, 1500],
    [10000, 10000, 30000, 10000],
    [10000, 10000, 0, 1500],
  ])('preview and settlement agree for gross %s / passenger %s / distance %s', async (gross, passenger, travelled, expected) => {
    const { service, booking } = fixture(gross, passenger, travelled);
    const preview = await service.previewPassengerInterruptionFare('booking', 'passenger');
    expect(preview).toMatchObject({ bookingId: 'booking', isEstimate: true, passengerAmount: expected,
      minimumAmount: Math.min(1500, passenger), originalPassengerAmount: passenger });
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
    expect(service.walletService.creditBookingFareAdjustment).not.toHaveBeenCalled();
    const result = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(result.paymentAmount).toBe(preview.passengerAmount);
    expect(result.grossPaymentAmount).toBe(preview.finalAmount);
    expect(result.interruptionFareLocked).toBe(true);
    expect(result.status).toBe(BookingStatus.COMPLETED);
    expect(result.paymentMode).toBe(TripPaymentMode.CASH);
    expect(result.paymentStatus).toBe(BookingPaymentStatus.NOT_REQUIRED);
    expect(result.paymentAmount).toBeLessThanOrEqual(passenger);
    await service.applyFirstTripSubsidyPolicy(booking, booking.trip);
    expect(booking.paymentAmount).toBe(expected);
  });

  it('keeps the stored price for legacy bookings without a gross amount despite trip price edits', async () => {
    const { service, booking } = fixture();
    delete booking.grossPaymentAmount;
    const preview = await service.previewPassengerInterruptionFare('booking', 'passenger');
    expect(preview.originalPassengerAmount).toBe(10000);
    expect(preview.passengerAmount).toBe(2000);
    const result = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(result.paymentAmount).toBe(2000);
  });

  it.each([TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS])('credits only the prepaid difference for %s, once', async mode => {
    const { service, booking } = fixture();
    booking.paymentMode = mode;
    booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
    const preview = await service.previewPassengerInterruptionFare('booking', 'passenger');
    expect(preview.prepaidAmount).toBe(10000);
    await service.confirmPassengerTripInterruption('booking', 'driver');
    await expect(service.confirmPassengerTripInterruption('booking', 'driver')).rejects.toMatchObject({ status: 404 });
    expect(service.walletService.creditBookingFareAdjustment).toHaveBeenCalledTimes(1);
    expect(service.walletService.creditBookingFareAdjustment).toHaveBeenCalledWith(booking, 8000);
    expect(booking.paymentAmount).toBe(2000);
  });

  it('a free booking remains free even if the trip price changed', async () => {
    const { service } = fixture(0, 0);
    const result = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(result.paymentAmount).toBe(0);
    expect(result.grossPaymentAmount).toBe(0);
    expect(result.status).toBe(BookingStatus.COMPLETED);
    expect(service.walletService.creditBookingFareAdjustment).not.toHaveBeenCalled();
  });

  it('preview checks ownership before any distance or financial operation', async () => {
    const { service } = fixture();
    service.bookingRepository.findOne.mockResolvedValueOnce(null);
    await expect(service.previewPassengerInterruptionFare('booking', 'stranger')).rejects.toThrow('Réservation non trouvée');
    expect(service.bookingRepository.findOne).toHaveBeenCalledWith({ where: { id: 'booking', passengerId: 'stranger' }, relations: ['trip'] });
    expect(service.calculateRouteDistanceMeters).not.toHaveBeenCalled();
  });

  it.each(['not_boarded', 'completed', 'trip_finished'])('rejects preview outside a live onboard reservation: %s', async state => {
    const { service, booking } = fixture();
    if (state === 'not_boarded') { booking.pickedUp = false; booking.pickedUpConfirmedByPassenger = false; }
    if (state === 'completed') booking.status = BookingStatus.COMPLETED;
    if (state === 'trip_finished') booking.trip.status = TripStatus.COMPLETED;
    await expect(service.previewPassengerInterruptionFare('booking', 'passenger')).rejects.toThrow();
    expect(service.calculateRouteDistanceMeters).not.toHaveBeenCalled();
  });

  it('an unavailable estimate makes no state changes and never substitutes zero', async () => {
    const { service } = fixture();
    service.calculateRouteDistanceMeters.mockResolvedValue(null);
    await expect(service.previewPassengerInterruptionFare('booking', 'passenger')).rejects.toThrow('indisponible');
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
    expect(service.walletService.creditBookingFareAdjustment).not.toHaveBeenCalled();
  });

  it('validates coordinates before routing', async () => {
    const { service } = fixture();
    await expect(service.previewPassengerInterruptionFare('booking', 'passenger', { latitude: NaN, longitude: 300 })).rejects.toThrow();
    expect(service.calculateRouteDistanceMeters).not.toHaveBeenCalled();
  });

  it('ignores a forged departure point and prices only the recorded driver position', async () => {
    const { service } = fixture();
    const preview = await service.previewPassengerInterruptionFare('booking', 'passenger',
      { latitude: origin.coordinates[1], longitude: origin.coordinates[0] });
    expect(preview.passengerAmount).toBe(2000);
    expect(service.calculateRouteDistanceMeters).toHaveBeenCalledWith(origin, location, expect.any(String));
    expect(preview).not.toHaveProperty('evidence');
  });

  it.each(['missing', 'stale', 'future', 'invalid'])('does not substitute passenger coordinates for %s driver tracking', async state => {
    const { service, booking } = fixture();
    booking.passengerCurrentLocation = origin;
    if (state === 'missing') booking.trip.currentLocation = null;
    if (state === 'stale') booking.trip.lastLocationUpdateAt = new Date(Date.now() - 91000);
    if (state === 'future') booking.trip.lastLocationUpdateAt = new Date(Date.now() + 60000);
    if (state === 'invalid') booking.trip.currentLocation = { type: 'Point', coordinates: [NaN, -4.3] };
    await expect(service.previewPassengerInterruptionFare('booking', 'passenger',
      { latitude: -4.3, longitude: 15.3 })).rejects.toMatchObject({
      response: { code: 'INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE' },
    });
    expect(service.calculateRouteDistanceMeters).not.toHaveBeenCalled();
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
    expect(service.walletService.creditBookingFareAdjustment).not.toHaveBeenCalled();
  });

  it('does not reprice an in-flight electronic payment', async () => {
    const { service, booking } = fixture();
    booking.paymentMode = TripPaymentMode.ELECTRONIC;
    booking.paymentStatus = BookingPaymentStatus.INITIATED;
    booking.paymentTransactionId = 'payment';
    await expect(service.confirmPassengerTripInterruption('booking', 'driver')).rejects.toThrow('Un paiement est déjà en cours');
    expect(booking.paymentAmount).toBe(10000);
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
  });

  it('prefers the driver and includes fixed waiting fees in both the estimate and the final fare', async () => {
    const { service, booking } = fixture(10500, 10500, 5000);
    booking.waitingFeeAmount = '500.00';
    booking.passengerCurrentLocation = origin;
    booking.passengerLastLocationUpdateAt = new Date();
    const result = await service.estimatePassengerStop('booking', 'passenger');
    expect(result).toMatchObject({ estimateSource: 'driver', waitingFeeAmount: 500,
      minimumAmount: 2000, passengerAmount: 2500, originalPassengerAmount: 10500 });
    expect(result).not.toHaveProperty('evidence');
    expect(service.calculateRouteDistanceMeters).toHaveBeenCalledWith(origin, location, expect.any(String));
    const completed = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(completed.paymentAmount).toBe(result.passengerAmount);
  });

  it('uses a recent passenger fix only for information and refuses settlement until the driver returns', async () => {
    const { service, booking } = fixture(10500, 4500, 5000);
    booking.trip.lastLocationUpdateAt = new Date(Date.now() - 19 * 3600000);
    booking.passengerCurrentLocation = { type: 'Point', coordinates: [15.31, -4.31] };
    booking.passengerLastLocationUpdateAt = new Date();
    booking.waitingFeeAmount = 500;
    const result = await service.estimatePassengerStop('booking', 'passenger');
    expect(result).toMatchObject({ estimateSource: 'passenger', minimumAmount: 2000,
      passengerAmount: 2000, originalPassengerAmount: 4500, waitingFeeAmount: 500 });
    expect(result).not.toHaveProperty('evidence');
    expect(result).not.toHaveProperty('quoteExpiresAt');
    expect(service.calculateRouteDistanceMeters).toHaveBeenCalledWith(origin, booking.passengerCurrentLocation, expect.any(String));
    const stale = { response: { code: 'INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE' } };
    await expect(service.preparePassengerInterruptionFare('booking', 'passenger')).rejects.toMatchObject(stale);
    await expect(service.confirmPassengerTripInterruption('booking', 'driver')).rejects.toMatchObject(stale);
    expect(service.settlePaymentAfterArrival).not.toHaveBeenCalled();
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
    booking.trip.lastLocationUpdateAt = new Date();
    service.calculateRouteDistanceMeters.mockImplementation(async (_from, to) => to === destination ? 25000 : 20000);
    const completed = await service.confirmPassengerTripInterruption('booking', 'driver');
    expect(completed.paymentAmount).toBe(3700);
  });

  it.each(['missing', 'stale', 'future', 'invalid'])('returns bounds only for %s passenger tracking without a driver fix', async state => {
    const { service, booking } = fixture(10500, 4500);
    booking.trip.currentLocation = null;
    booking.waitingFeeAmount = 500;
    booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
    booking.passengerCurrentLocation = state === 'missing' ? null : state === 'invalid'
      ? { type: 'Point', coordinates: [NaN, -4.3] } : location;
    booking.passengerLastLocationUpdateAt = new Date(Date.now() + (state === 'future' ? 60000 : state === 'stale' ? -91000 : 0));
    const result = await service.estimatePassengerStop('booking', 'passenger');
    expect(result).toEqual({ bookingId: 'booking', isEstimate: true, currency: 'CDF', estimateSource: 'range',
      minimumAmount: 2000, originalPassengerAmount: 4500, waitingFeeAmount: 500, prepaidAmount: 4500 });
    expect(service.calculateRouteDistanceMeters).not.toHaveBeenCalled();
    expect(service.bookingRepository.save).not.toHaveBeenCalled();
    expect(service.settlePaymentAfterArrival).not.toHaveBeenCalled();
  });

  it('bounds a low fare even if distance is unavailable and rejects an ineligible passenger', async () => {
    const { service, booking } = fixture(1200);
    service.calculateRouteDistanceMeters.mockResolvedValue(null);
    await expect(service.estimatePassengerStop('booking', 'passenger')).resolves.toMatchObject({
      estimateSource: 'range', minimumAmount: 1200, originalPassengerAmount: 1200,
    });
    expect(service.bookingRepository.findOne).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'booking', passengerId: 'passenger' },
    }));
    booking.pickedUp = booking.pickedUpConfirmedByPassenger = false;
    await expect(service.estimatePassengerStop('booking', 'passenger')).rejects.toMatchObject({ status: 400 });
    service.bookingRepository.findOne.mockResolvedValueOnce(null);
    await expect(service.estimatePassengerStop('booking', 'other')).rejects.toMatchObject({ status: 404 });
  });
});
