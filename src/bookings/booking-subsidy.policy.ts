import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from './entities/booking.entity';
import type { Trip } from '../trips/entities/trip.entity';
import { cappedFirstTripFare } from './first-trip-subsidy.policy';
import {
  resolveBookingGrossPaymentAmount,
  resetFirstTripSubsidyReservation,
} from './booking-fare.policy';

export const RELEASED_SUBSIDY_STATUSES = [
  BookingStatus.CANCELLED,
  BookingStatus.REJECTED,
  BookingStatus.EXPIRED,
  BookingStatus.NO_SHOW,
  BookingStatus.BOARDING_UNCERTAIN,
];

export interface BookingFareBreakdown {
  grossAmount: number;
  passengerAmount: number;
  firstTripSubsidyApplied: boolean;
  passengerPaymentRate: number | null;
  zwangaSubsidyAmount: number;
}

/** Queries are supplied by the caller's transaction; the policy never opens one. */
export interface BookingSubsidyEligibility {
  enabled(): boolean;
  currency(): string;
  hasCompletedRide(): Promise<boolean>;
  hasOtherSubsidyReservation(): Promise<boolean>;
}

export async function canReserveBookingSubsidy(
  booking: Booking,
  grossAmount: number,
  context: BookingSubsidyEligibility,
): Promise<boolean> {
  if (
    !context.enabled() ||
    grossAmount <= 0 ||
    (booking.paymentCurrency || context.currency()) !== 'CDF'
  )
    return false;
  if (
    RELEASED_SUBSIDY_STATUSES.includes(booking.status) ||
    !booking.passengerId
  )
    return false;
  if (await context.hasCompletedRide()) return false;
  return !(await context.hasOtherSubsidyReservation());
}

export function isBookingSubsidyReserved(booking: Booking): boolean {
  return Boolean(
    booking.firstTripSubsidyApplied &&
    !RELEASED_SUBSIDY_STATUSES.includes(booking.status),
  );
}

const roundMoney = (value: number): number =>
  Math.round(Number(value) * 100) / 100;
function persistedRate(booking: Booking, fallback: () => number): number {
  const rate = Number(booking.passengerPaymentRate);
  return Number.isFinite(rate) && rate > 0 && rate < 1 ? rate : fallback();
}

export function subsidyEnabled(
  raw: string | boolean | undefined | null,
  warn: (message: string) => void,
): boolean {
  if (raw === undefined || raw === null || raw === '') return false;
  if (typeof raw === 'boolean') return raw;
  const normalized = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  warn('FIRST_TRIP_SUBSIDY_ENABLED is invalid; using false');
  return false;
}

export function subsidyPassengerRate(
  raw: string | number | undefined | null,
  warn: (message: string) => void,
): number {
  const rate = Number(raw ?? 0.4);
  if (Number.isFinite(rate) && rate > 0 && rate < 1) return rate;
  warn('FIRST_TRIP_PASSENGER_PAYMENT_RATE is invalid; using 0.4');
  return 0.4;
}

export function tripPaymentCurrency(raw: string | undefined | null): string {
  return (raw?.trim() || 'CDF').toUpperCase();
}

export async function applyBookingSubsidy(
  booking: Booking,
  trip: Trip,
  context: {
    canReserve(booking: Booking, grossAmount: number): Promise<boolean>;
    passengerRate(): number;
  },
): Promise<BookingFareBreakdown> {
  if (booking.mixedPaymentAt) {
    return buildBookingFareBreakdown(
      booking,
      Number(booking.grossPaymentAmount),
      Number(booking.paymentAmount) + Number(booking.mixedTokenAmount),
    );
  }
  if (booking.interruptionFareLocked) {
    return buildBookingFareBreakdown(
      booking,
      Number(booking.grossPaymentAmount),
      Number(booking.paymentAmount),
    );
  }
  // Preserve existing commitments, including legacy fares above the new ceiling.
  // Such legacy earnings are blocked at withdrawal pending reconciliation.
  if (
    isBookingSubsidyReserved(booking) &&
    booking.grossPaymentAmount != null &&
    booking.paymentAmount != null
  ) {
    const gross = Number(booking.grossPaymentAmount);
    const passenger = Number(booking.paymentAmount);
    const subsidy = Number(booking.zwangaSubsidyAmount);
    const agreedGross = roundMoney(passenger + subsidy);
    if (
      [gross, passenger, subsidy].every(Number.isFinite) &&
      gross > 0 &&
      passenger >= 0 &&
      subsidy >= 0
    ) {
      if (roundMoney(gross) === agreedGross) {
        return buildBookingFareBreakdown(booking, gross, passenger);
      }
      // A driver can accept a lower proposed fare before pickup. Reduce both
      // shares proportionally; never keep an inconsistent old subsidy snapshot.
      if (gross < agreedGross) {
        booking.paymentAmount = roundMoney((gross * passenger) / agreedGross);
        booking.zwangaSubsidyAmount = roundMoney(gross - booking.paymentAmount);
        booking.passengerPaymentRate = booking.paymentAmount / gross;
        return buildBookingFareBreakdown(booking, gross, booking.paymentAmount);
      }
    }
  }
  const grossAmount = resolveBookingGrossPaymentAmount(booking, trip);
  booking.grossPaymentAmount = grossAmount;

  if (grossAmount <= 0) {
    resetFirstTripSubsidyReservation(booking, trip, 0);
    return buildBookingFareBreakdown(booking, 0, 0);
  }

  if (
    booking.paymentStatus === BookingPaymentStatus.SUCCEEDED &&
    !isBookingSubsidyReserved(booking)
  ) {
    booking.paymentAmount = roundMoney(
      Number(booking.paymentAmount ?? grossAmount),
    );
    booking.firstTripSubsidyApplied = false;
    booking.passengerPaymentRate = null;
    booking.zwangaSubsidyAmount = 0;
    return buildBookingFareBreakdown(
      booking,
      grossAmount,
      booking.paymentAmount,
    );
  }

  const canUseSubsidy =
    isBookingSubsidyReserved(booking) ||
    (await context.canReserve(booking, grossAmount));

  if (!canUseSubsidy) {
    resetFirstTripSubsidyReservation(booking, trip, grossAmount);
    return buildBookingFareBreakdown(booking, grossAmount, grossAmount);
  }

  const passengerPaymentRate = isBookingSubsidyReserved(booking)
    ? persistedRate(booking, context.passengerRate)
    : context.passengerRate();
  const { passengerAmount, subsidyAmount: zwangaSubsidyAmount } =
    cappedFirstTripFare(grossAmount, passengerPaymentRate);

  booking.firstTripSubsidyApplied = true;
  booking.passengerPaymentRate = passengerAmount / grossAmount;
  booking.paymentAmount = passengerAmount;
  booking.zwangaSubsidyAmount = zwangaSubsidyAmount;

  return buildBookingFareBreakdown(booking, grossAmount, passengerAmount);
}

function buildBookingFareBreakdown(
  booking: Booking,
  grossAmount: number,
  passengerAmount: number,
): BookingFareBreakdown {
  return {
    grossAmount: roundMoney(grossAmount),
    passengerAmount: roundMoney(passengerAmount),
    firstTripSubsidyApplied: Boolean(booking.firstTripSubsidyApplied),
    passengerPaymentRate:
      booking.passengerPaymentRate === null ||
      booking.passengerPaymentRate === undefined
        ? null
        : Number(booking.passengerPaymentRate),
    zwangaSubsidyAmount: roundMoney(Number(booking.zwangaSubsidyAmount ?? 0)),
  };
}
