import type { Booking } from './entities/booking.entity';
import type { Trip } from '../trips/entities/trip.entity';
import {
  calculateBookingPaymentAmount,
  resolveBookingGrossPaymentAmount,
  releaseFirstTripSubsidyReservation,
  resetFirstTripSubsidyReservation,
} from './booking-fare.policy';

describe('shared booking fare rules', () => {
  const trip = { pricePerSeat: 2500 } as Trip;
  it('retains the original whole-franc public fare calculation', () => {
    expect(calculateBookingPaymentAmount(trip, 2)).toBe(5000);
    expect(
      calculateBookingPaymentAmount({ pricePerSeat: 2500.4 } as Trip, 2),
    ).toBe(5001);
  });
  it.each([0, -1, NaN, Infinity])(
    'retains the zero fare for invalid seats or price %s',
    (value) => {
      expect(calculateBookingPaymentAmount(trip, value)).toBe(0);
      expect(
        calculateBookingPaymentAmount({ pricePerSeat: value } as Trip, 1),
      ).toBe(0);
    },
  );
  it('retains free-trip handling', () => {
    expect(calculateBookingPaymentAmount({ ...trip, isFree: true }, 2)).toBe(0);
  });
  it('prefers the committed gross fare, including zero, over current trip pricing', () => {
    expect(
      resolveBookingGrossPaymentAmount(
        { grossPaymentAmount: '1234.56' } as any,
        trip,
      ),
    ).toBe(1234.56);
    expect(
      resolveBookingGrossPaymentAmount(
        { grossPaymentAmount: 0 } as Booking,
        trip,
      ),
    ).toBe(0);
  });
  it('falls back to an adjusted fare, then to the public price', () => {
    expect(
      resolveBookingGrossPaymentAmount(
        { fareAdjustedAt: new Date(), paymentAmount: 1234.567 } as Booking,
        trip,
      ),
    ).toBe(1234.57);
    expect(
      resolveBookingGrossPaymentAmount(
        { numberOfSeats: 2, paymentAmount: 1000 } as Booking,
        trip,
      ),
    ).toBe(5000);
  });
  it('releases a subsidy without replacing an agreed fare by the public price', () => {
    const booking = {
      grossPaymentAmount: 4000,
      paymentAmount: 1600,
      numberOfSeats: 2,
      firstTripSubsidyApplied: true,
      passengerPaymentRate: 0.4,
      zwangaSubsidyAmount: 2400,
    } as Booking;
    releaseFirstTripSubsidyReservation(booking, trip);
    expect(booking).toMatchObject({
      grossPaymentAmount: 4000,
      paymentAmount: 4000,
      firstTripSubsidyApplied: false,
      passengerPaymentRate: null,
      zwangaSubsidyAmount: 0,
    });
  });
  it('does not mutate an unsubsidized booking', () => {
    const booking = { paymentAmount: 1234 } as Booking;
    releaseFirstTripSubsidyReservation(booking, trip);
    expect(booking).toEqual({ paymentAmount: 1234 });
  });
  it('honors an explicit zero override', () => {
    const booking = {
      grossPaymentAmount: 4000,
      firstTripSubsidyApplied: true,
    } as Booking;
    resetFirstTripSubsidyReservation(booking, trip, 0);
    expect(booking.paymentAmount).toBe(0);
  });
});
