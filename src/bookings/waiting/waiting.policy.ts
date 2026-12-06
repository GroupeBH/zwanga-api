import { Booking, BookingPaymentStatus, BookingStatus } from '../entities/booking.entity';

/** Business rule confirmed on 2026-12-05: 5 free minutes, then 100 FC per minute. */
export const WAIT_FREE_MINUTES = 5;
export const WAIT_RATE_PER_MINUTE_CDF = 100;
/** Safety ceiling for one waiting period (one hour in total), so a forgotten stop cannot grow without limit. */
export const WAIT_MAX_BILLABLE_MINUTES = 55;
/** Beyond this distance the vehicle is no longer waiting at the pickup point (same as the no-show rule). */
export const PICKUP_DEPARTURE_METERS = 150;
/** An unanswered stop request must not block the passenger from asking again. */
export const STOP_REQUEST_TTL_MS = 10 * 60_000;
/** The vehicle left the place where it stopped: the stop is over. */
export const STOP_VEHICLE_RESUMED_METERS = 150;
/** Hysteresis around GPS noise for the passenger-away-from-vehicle trace. */
export const SEPARATION_START_METERS = 80;
export const SEPARATION_END_METERS = 50;
const MAX_BOOKING_AMOUNT_CDF = 99_999_999;

export interface WaitTerms {
  freeMinutes: number;
  ratePerMinute: number;
  maxBillableMinutes: number;
}

export const WAIT_TERMS: Readonly<WaitTerms & { currency: 'CDF' }> = Object.freeze({
  freeMinutes: WAIT_FREE_MINUTES,
  ratePerMinute: WAIT_RATE_PER_MINUTE_CDF,
  maxBillableMinutes: WAIT_MAX_BILLABLE_MINUTES,
  currency: 'CDF',
});

/** Only complete minutes beyond the free period are billed: 5 min 59 s is free, 6 min costs one minute. */
export function calculateWaitFee(startedAt: Date, endedAt: Date, terms: WaitTerms = WAIT_TERMS) {
  const start = startedAt.getTime();
  const end = endedAt.getTime();
  if (![start, end, terms.freeMinutes, terms.ratePerMinute, terms.maxBillableMinutes].every(Number.isFinite) ||
    terms.freeMinutes < 0 || terms.ratePerMinute < 0 || terms.maxBillableMinutes < 0) {
    throw new Error('Invalid waiting fee inputs');
  }
  const elapsedMs = Math.max(0, end - start);
  const billableMinutes = Math.min(
    terms.maxBillableMinutes,
    Math.max(0, Math.floor(elapsedMs / 60_000) - terms.freeMinutes),
  );
  return {
    elapsedSeconds: Math.floor(elapsedMs / 1000),
    billableMinutes,
    feeAmount: Math.round(billableMinutes * terms.ratePerMinute * 100) / 100,
  };
}

/** Moment after which a waiting period adds nothing more. */
export function waitBillingEnd(startedAt: Date, terms: WaitTerms = WAIT_TERMS): Date {
  return new Date(startedAt.getTime() + (terms.freeMinutes + terms.maxBillableMinutes) * 60_000);
}

export function waitFreeUntil(startedAt: Date, terms: WaitTerms = WAIT_TERMS): Date {
  return new Date(startedAt.getTime() + terms.freeMinutes * 60_000);
}

/** A driver who arrives before the agreed departure time is early: waiting only counts from that time. */
export function pickupWaitStart(driverArrivedAt: Date, tripDepartureDate?: Date | string | null): Date {
  const departure = tripDepartureDate ? new Date(tripDepartureDate).getTime() : NaN;
  return new Date(Number.isFinite(departure) ? Math.max(driverArrivedAt.getTime(), departure) : driverArrivedAt.getTime());
}

/** End of the billable wait at the pickup point: the earliest proof that the driver was no longer
 * waiting. Returns the start itself (no wait) when no such proof can be trusted.
 */
export function pickupWaitEnd(input: {
  startedAt: Date;
  /** Boarding validation time. */
  validatedAt: Date;
  /** Both phones first seen together, when automatic detection knows it. */
  togetherSince?: Date | null;
  /** Last GPS sample of the vehicle at the pickup point, once it was seen away from it. */
  lastSeenAtPickup?: Date | null;
  /** The vehicle's last known position is away from the pickup point. */
  vehicleAway: boolean;
}): { endedAt: Date; departureUnknown: boolean } {
  const valid = (value?: Date | null) => (value && Number.isFinite(value.getTime()) ? value.getTime() : null);
  const proofs = [valid(input.togetherSince), valid(input.lastSeenAtPickup)].filter((value): value is number => value !== null);
  // Validated late and far from the pickup point with no trace of the departure: the wait cannot be measured.
  if (!proofs.length && input.vehicleAway) return { endedAt: input.startedAt, departureUnknown: true };
  const end = Math.min(input.validatedAt.getTime(), ...proofs);
  return { endedAt: new Date(Math.max(input.startedAt.getTime(), end)), departureUnknown: false };
}

export function isBoarded(booking: Booking): boolean {
  return Boolean(booking.pickedUp || booking.pickedUpConfirmedByPassenger || booking.pickedUpAt || booking.pickedUpConfirmedAt);
}

export function isDroppedOff(booking: Booking): boolean {
  return Boolean(booking.status === BookingStatus.COMPLETED || booking.droppedOff ||
    booking.droppedOffConfirmedByPassenger || booking.droppedOffAt || booking.droppedOffConfirmedAt);
}

export type WaitFeeBlockReason = 'ride_finished' | 'not_boarded' | 'payment_started' | 'free_ride' | 'amount_limit';

/** Why a waiting fee cannot be added to this booking price, or null when it can.
 * The price is only touched while the ride is on board and no settlement has started.
 */
export function waitFeeBlockReason(booking: Booking, feeAmount: number): WaitFeeBlockReason | null {
  if (booking.status !== BookingStatus.ACCEPTED || isDroppedOff(booking)) return 'ride_finished';
  // The cash commission reserve only follows a higher price without new funds once the passenger is on board.
  if (!booking.pickedUp) return 'not_boarded';
  if (booking.interruptionFareLocked || booking.mixedPaymentAt || booking.tokenCashFallbackAt || booking.cashReceivedAt ||
    booking.paymentStatus === BookingPaymentStatus.SUCCEEDED || booking.paymentStatus === BookingPaymentStatus.INITIATED ||
    booking.paymentTransactionId || booking.paymentReference || booking.paidAt) {
    return 'payment_started';
  }
  const passengerAmount = Number(booking.paymentAmount);
  if (booking.paymentAmount == null || !Number.isFinite(passengerAmount) || passengerAmount <= 0) return 'free_ride';
  const grossAmount = Number(booking.grossPaymentAmount ?? passengerAmount + Number(booking.zwangaSubsidyAmount ?? 0));
  if (!Number.isFinite(grossAmount) || grossAmount + feeAmount > MAX_BOOKING_AMOUNT_CDF) return 'amount_limit';
  return null;
}

/** The fee is paid in full by the passenger and never subsidised: gross and passenger share grow together. */
export function addWaitFeeToFare(booking: Booking, feeAmount: number) {
  const round = (value: number) => Math.round(value * 100) / 100;
  const passengerAmount = round(Number(booking.paymentAmount) + feeAmount);
  const subsidyAmount = round(Number(booking.zwangaSubsidyAmount ?? 0));
  const grossAmount = round(Number(booking.grossPaymentAmount ?? Number(booking.paymentAmount) + subsidyAmount) + feeAmount);
  return {
    grossAmount,
    passengerAmount,
    waitingFeeAmount: round(Number(booking.waitingFeeAmount ?? 0) + feeAmount),
    // Same convention as applyBookingSubsidy: the stored rate is the effective passenger share.
    passengerPaymentRate: booking.firstTripSubsidyApplied && grossAmount > 0
      ? passengerAmount / grossAmount
      : booking.passengerPaymentRate ?? null,
  };
}

/** Whole francs with French grouping, for texts shown to people. */
export function formatWaitAmount(amount: number | string): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(amount)));
}
