import { BadRequestException } from '@nestjs/common';
import { cappedFirstTripFare } from '../first-trip-subsidy.policy';

export const DESTINATION_CHANGE_QUOTE_TTL_MS = 3 * 60 * 1000;
export const DESTINATION_CHANGE_MAX_LOCATION_DRIFT_METERS = 1_000;
export const MAX_BOOKING_FARE_CDF = 99_999_999;
export const MINIMUM_BOOKING_FARE_PER_SEAT_CDF = 2_500;

export interface DestinationFareInputs {
  currentGrossAmount: number;
  currentPassengerAmount: number;
  numberOfSeats: number;
  travelledRouteMeters: number;
  oldRemainingRouteMeters: number;
  newRemainingRouteMeters: number;
  firstTripSubsidyApplied: boolean;
  passengerPaymentRate: number | null;
  /** Waiting fees already included in both current amounts; they do not depend on the route. */
  waitingFeeAmount?: number;
}

type DestinationFare = ReturnType<typeof priceDestinationChange>;

/** Price the consumed route plus the new remaining route at the agreed km rate.
 * Waiting fees already charged are set aside before the route ratio and added back unchanged.
 */
export function calculateDestinationChangeFare(input: DestinationFareInputs): DestinationFare {
  const waitingFee = Number(input.waitingFeeAmount ?? 0);
  if (!waitingFee) return priceDestinationChange(input);
  if (!Number.isFinite(waitingFee) || waitingFee < 0 || waitingFee > input.currentPassengerAmount) {
    throw new BadRequestException('Les distances ou le prix du trajet sont indisponibles.');
  }
  const routeGrossAmount = input.currentGrossAmount - waitingFee;
  const routePassengerAmount = input.currentPassengerAmount - waitingFee;
  const fare = priceDestinationChange({
    ...input,
    currentGrossAmount: routeGrossAmount,
    currentPassengerAmount: routePassengerAmount,
    // The stored rate is the effective share including the fee: recover the share of the route alone.
    passengerPaymentRate: input.firstTripSubsidyApplied && routeGrossAmount > 0
      ? routePassengerAmount / routeGrossAmount
      : input.passengerPaymentRate,
  });
  if (fare.grossAmount + waitingFee > MAX_BOOKING_FARE_CDF) {
    throw new BadRequestException('Le nouveau prix dépasse la limite autorisée.');
  }
  return {
    ...fare,
    currentGrossAmount: fare.currentGrossAmount + waitingFee,
    currentPassengerAmount: fare.currentPassengerAmount + waitingFee,
    grossAmount: fare.grossAmount + waitingFee,
    passengerAmount: fare.passengerAmount + waitingFee,
  };
}

function priceDestinationChange(input: DestinationFareInputs) {
  const values = [
    input.currentGrossAmount,
    input.currentPassengerAmount,
    input.numberOfSeats,
    input.travelledRouteMeters,
    input.oldRemainingRouteMeters,
    input.newRemainingRouteMeters,
  ];
  if (
    !values.every(Number.isFinite) ||
    input.currentGrossAmount < 0 ||
    input.currentPassengerAmount < 0 ||
    input.currentPassengerAmount > input.currentGrossAmount ||
    !Number.isSafeInteger(input.numberOfSeats) ||
    input.numberOfSeats < 1 ||
    input.travelledRouteMeters < 0 ||
    input.oldRemainingRouteMeters < 0 ||
    input.newRemainingRouteMeters < 0
  ) {
    throw new BadRequestException('Les distances ou le prix du trajet sont indisponibles.');
  }

  if (input.currentGrossAmount === 0) {
    return {
      currency: 'CDF' as const,
      currentGrossAmount: 0,
      currentPassengerAmount: 0,
      grossAmount: 0,
      passengerAmount: 0,
      subsidyAmount: 0,
      adjustmentAmount: 0,
      passengerAdjustmentAmount: 0,
      originalRouteMeters: Math.round(input.travelledRouteMeters + input.oldRemainingRouteMeters),
      travelledRouteMeters: Math.round(input.travelledRouteMeters),
      oldRemainingRouteMeters: Math.round(input.oldRemainingRouteMeters),
      newRemainingRouteMeters: Math.round(input.newRemainingRouteMeters),
      newRouteMeters: Math.round(input.travelledRouteMeters + input.newRemainingRouteMeters),
      pricePerKilometer: 0,
    };
  }

  const currentRouteMeters = input.travelledRouteMeters + input.oldRemainingRouteMeters;
  if (currentRouteMeters <= 0) {
    throw new BadRequestException('La distance du trajet ne permet pas de recalculer le prix.');
  }

  const newRouteMeters = input.travelledRouteMeters + input.newRemainingRouteMeters;
  // A shorter route never drops below the usual minimum, but the minimum
  // itself must not raise a fare that was agreed below it.
  const minimumFare = Math.min(
    input.currentGrossAmount,
    MINIMUM_BOOKING_FARE_PER_SEAT_CDF * input.numberOfSeats,
  );
  const grossAmount = Math.round(
    Math.max(minimumFare, input.currentGrossAmount * (newRouteMeters / currentRouteMeters)),
  );
  if (!Number.isSafeInteger(grossAmount) || grossAmount > MAX_BOOKING_FARE_CDF) {
    throw new BadRequestException('Le nouveau prix dépasse la limite autorisée.');
  }

  let passengerAmount = grossAmount;
  let subsidyAmount = 0;
  if (input.firstTripSubsidyApplied) {
    const rate = Number(input.passengerPaymentRate);
    if (!Number.isFinite(rate) || rate <= 0 || rate >= 1) {
      throw new BadRequestException('Le tarif subventionné de cette réservation doit être vérifié.');
    }
    const fare = cappedFirstTripFare(grossAmount, rate);
    passengerAmount = fare.passengerAmount;
    subsidyAmount = fare.subsidyAmount;
  }

  return {
    currency: 'CDF' as const,
    currentGrossAmount: Math.round(input.currentGrossAmount),
    currentPassengerAmount: Math.round(input.currentPassengerAmount),
    grossAmount,
    passengerAmount,
    subsidyAmount,
    adjustmentAmount: grossAmount - Math.round(input.currentGrossAmount),
    passengerAdjustmentAmount:
      passengerAmount - Math.round(input.currentPassengerAmount),
    originalRouteMeters: Math.round(currentRouteMeters),
    travelledRouteMeters: Math.round(input.travelledRouteMeters),
    oldRemainingRouteMeters: Math.round(input.oldRemainingRouteMeters),
    newRemainingRouteMeters: Math.round(input.newRemainingRouteMeters),
    newRouteMeters: Math.round(newRouteMeters),
    pricePerKilometer:
      Math.round((input.currentGrossAmount / (currentRouteMeters / 1000)) * 100) / 100,
  };
}

/** Whole francs with French grouping, for texts shown to people (push, cards). */
export function formatDestinationChangeAmount(amount: number | string): string {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(amount)));
}
