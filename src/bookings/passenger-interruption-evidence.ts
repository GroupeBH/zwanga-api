import { ConflictException } from '@nestjs/common';
import type { Point } from 'typeorm';
import type { Booking } from './entities/booking.entity';
import { calculatePointDistanceMeters } from './progression/ride-progress-geometry';
import { LIVE_LOCATION_FRESHNESS_MS, MAX_LOCATION_CLOCK_SKEW_MS } from '../common/utils/tracking-coordinates';

export interface PassengerInterruptionEvidence {
  location: Point;
  recordedAt: number;
  fareRevision: string;
}

const MAX_QUOTE_DRIFT_METERS = 100;

function fresh(timestamp: number, now: number) {
  return (
    Number.isFinite(timestamp) &&
    timestamp <= now + MAX_LOCATION_CLOCK_SKEW_MS &&
    now - timestamp <= LIVE_LOCATION_FRESHNESS_MS
  );
}

/** Freeze every input read by the fare calculator, not tracking's noisy updatedAt. */
export function passengerInterruptionFareRevision(booking: Booking, trip = booking.trip): string {
  return JSON.stringify([
    booking.id,
    booking.tripId,
    booking.passengerId,
    trip.driverId,
    booking.passengerOriginPoint ?? trip.departurePoint,
    booking.passengerDestinationPoint ?? trip.arrivalPoint,
    booking.numberOfSeats,
    trip.pricePerSeat,
    trip.isFree,
    booking.paymentAmount,
    booking.grossPaymentAmount,
    booking.originalPaymentAmount,
    booking.waitingFeeAmount,
    booking.paymentCurrency,
    booking.firstTripSubsidyApplied,
    booking.passengerPaymentRate,
    booking.fareAdjustedAt,
    booking.plannedDistanceMeters,
    booking.travelledDistanceMeters,
    booking.pricePerKilometer,
    booking.fareAdjustmentAmount,
  ]);
}

/** A fresh recorded fix alone is not evidence for a financial decision. */
export function freshInterruptionFix(
  point: Point | null | undefined,
  timestamp: Date | null | undefined,
  now = Date.now(),
) {
  const recordedAt = timestamp ? new Date(timestamp).getTime() : NaN;
  const [longitude, latitude] = point?.coordinates ?? [];
  if (
    point?.type !== 'Point' ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180 ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    !fresh(recordedAt, now)
  ) {
    return null;
  }
  const location: Point = { type: 'Point', coordinates: [longitude, latitude] };
  return { location, recordedAt };
}

/** A request body or passenger GPS must never choose the financial stopping point. */
export function capturePassengerInterruptionEvidence(
  booking: Booking,
  now = Date.now(),
): PassengerInterruptionEvidence {
  const fix = freshInterruptionFix(
    booking.trip?.currentLocation,
    booking.trip?.lastLocationUpdateAt,
    now,
  );
  if (!fix) {
    throw new ConflictException({
      code: 'INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE',
      message:
        'Position du conducteur indisponible ou non actualisée. Le montant reste inchangé. Demandez un arrêt sécurisé au conducteur ou contactez l’assistance.',
    });
  }
  return {
    ...fix,
    fareRevision: passengerInterruptionFareRevision(booking),
  };
}

/** Call after locking trip and booking, before any fare or completion write. No I/O. */
export function assertPassengerInterruptionEvidence(
  booking: Booking,
  evidence: PassengerInterruptionEvidence,
  now = Date.now(),
) {
  const current = capturePassengerInterruptionEvidence(booking, now);
  const drift = calculatePointDistanceMeters(
    current.location,
    evidence.location,
  );
  if (
    !fresh(evidence.recordedAt, now) ||
    current.recordedAt < evidence.recordedAt ||
    evidence.fareRevision !== current.fareRevision ||
    drift === null ||
    !Number.isFinite(drift) ||
    drift > MAX_QUOTE_DRIFT_METERS
  ) {
    throw new ConflictException({
      code: 'INTERRUPTION_QUOTE_CHANGED',
      message:
        'La position ou le tarif a changé. Actualisez l’estimation avant de confirmer. Aucun nouveau montant n’a été enregistré.',
    });
  }
}
