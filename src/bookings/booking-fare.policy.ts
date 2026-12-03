import type { Booking } from './entities/booking.entity';
import type { Trip } from '../trips/entities/trip.entity';

// Pure fare rules shared by reservation commands and the legacy payment facade.
// No repository, configuration, payment provider or transaction is opened here.
const roundMoney = (value: number): number =>
  Math.round(Number(value) * 100) / 100;

export function calculateBookingPaymentAmount(
  trip: Trip,
  numberOfSeats: number,
): number {
  const pricePerSeat = Number(trip.pricePerSeat ?? 0);
  const seats = Number(numberOfSeats ?? 0);
  if (
    !Number.isFinite(pricePerSeat) ||
    !Number.isFinite(seats) ||
    pricePerSeat <= 0 ||
    seats <= 0 ||
    trip.isFree
  )
    return 0;
  return Math.round(pricePerSeat * seats);
}

export function resolveBookingGrossPaymentAmount(
  booking: Booking,
  trip: Trip,
): number {
  const persistedGrossAmount = Number(booking.grossPaymentAmount);
  if (
    booking.grossPaymentAmount !== null &&
    booking.grossPaymentAmount !== undefined &&
    Number.isFinite(persistedGrossAmount) &&
    persistedGrossAmount >= 0
  ) {
    return roundMoney(persistedGrossAmount);
  }
  const persistedAmount = Number(booking.paymentAmount);
  if (
    booking.fareAdjustedAt &&
    booking.paymentAmount !== null &&
    booking.paymentAmount !== undefined &&
    Number.isFinite(persistedAmount) &&
    persistedAmount >= 0
  ) {
    return roundMoney(persistedAmount);
  }
  return calculateBookingPaymentAmount(trip, booking.numberOfSeats);
}

export function resetFirstTripSubsidyReservation(
  booking: Booking,
  trip?: Trip,
  grossAmountOverride?: number,
): void {
  const grossAmount =
    grossAmountOverride ??
    (trip ? resolveBookingGrossPaymentAmount(booking, trip) : 0);
  const normalizedGrossAmount = roundMoney(Math.max(0, grossAmount));
  booking.grossPaymentAmount = normalizedGrossAmount;
  booking.paymentAmount = normalizedGrossAmount;
  booking.firstTripSubsidyApplied = false;
  booking.passengerPaymentRate = null;
  booking.zwangaSubsidyAmount = 0;
}

export function releaseFirstTripSubsidyReservation(
  booking: Booking,
  trip?: Trip,
): void {
  if (booking.firstTripSubsidyApplied)
    resetFirstTripSubsidyReservation(booking, trip);
}
