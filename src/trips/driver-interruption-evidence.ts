import { ConflictException } from '@nestjs/common';
import { createHash } from 'crypto';
import type { Point } from 'typeorm';
import type { InterruptionFareQuote } from '../bookings/interruption-fare';
import type { Booking } from '../bookings/entities/booking.entity';
import { passengerInterruptionFareRevision } from '../bookings/passenger-interruption-evidence';
import {
  LIVE_LOCATION_FRESHNESS_MS,
  MAX_LOCATION_CLOCK_SKEW_MS,
} from '../common/utils/tracking-coordinates';
import type { Trip } from './entities/trip.entity';
import type { DriverTripInterruptionRequest } from './entities/trip-interruption.entity';

export type DriverInterruptionStoredQuote = InterruptionFareQuote & {
  /** Binds the agreed stop, itinerary and fare inputs without storing extra coordinates. */
  locationRevision?: string;
};

export function driverQuoteRevision(
  locationRevision: string,
  booking: Booking,
  trip: Trip,
) {
  return createHash('sha256')
    .update('driver-quote-v2:')
    .update(locationRevision)
    .update(passengerInterruptionFareRevision(booking, trip))
    .digest('hex');
}

function validPoint(point: Point | null | undefined): point is Point {
  const [longitude, latitude] = point?.coordinates ?? [];
  return (
    point?.type === 'Point' &&
    point.coordinates.length === 2 &&
    Number.isFinite(longitude) &&
    Math.abs(longitude) <= 180 &&
    Number.isFinite(latitude) &&
    Math.abs(latitude) <= 90
  );
}

function milliseconds(date: Date | null | undefined) {
  return date ? new Date(date).getTime() : NaN;
}

function freshAt(recordedAt: number, frozenAt: number) {
  return (
    Number.isFinite(recordedAt) &&
    Number.isFinite(frozenAt) &&
    recordedAt <= frozenAt + MAX_LOCATION_CLOCK_SKEW_MS &&
    frozenAt - recordedAt <= LIVE_LOCATION_FRESHNESS_MS
  );
}

/** Call with the trip locked, when the last passenger agrees to pause.
 * Missing GPS must not prevent a pause, but cannot authorize a new fare. */
export function freezeDriverInterruptionLocation(trip: Trip, now: Date) {
  if (
    !validPoint(trip.currentLocation) ||
    !freshAt(milliseconds(trip.lastLocationUpdateAt), now.getTime())
  ) {
    return { requestedLocation: null, fareLocationRecordedAt: null };
  }
  return {
    requestedLocation: {
      type: 'Point' as const,
      coordinates: [...trip.currentLocation.coordinates],
    },
    fareLocationRecordedAt: new Date(trip.lastLocationUpdateAt!),
  };
}

/** Validate freshness at the pause, not at a later decision after waiting.
 * Legacy client-supplied locations have no recorded-at proof and fail closed. */
export function driverInterruptionEvidence(
  request: DriverTripInterruptionRequest,
  now = Date.now(),
) {
  const recordedAt = milliseconds(request.fareLocationRecordedAt);
  const frozenAt = milliseconds(request.confirmedAt);
  if (
    !validPoint(request.requestedLocation) ||
    !freshAt(recordedAt, frozenAt) ||
    frozenAt > now
  ) {
    throw new ConflictException({
      code: 'INTERRUPTION_DRIVER_LOCATION_UNAVAILABLE',
      message:
        "La position du conducteur n'a pas été vérifiée au moment de la pause. Aucun nouveau tarif ne peut être validé. Vous pouvez attendre, reprendre le trajet ou contacter l'assistance.",
    });
  }
  const location: Point = {
    type: 'Point',
    coordinates: [...request.requestedLocation.coordinates],
  };
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        'driver-interruption-v1',
        request.id,
        request.tripId,
        request.requestedByDriverId,
        location.coordinates,
        recordedAt,
        frozenAt,
      ]),
    )
    .digest('hex');
  return { location, revision };
}

export function assertDriverInterruptionQuoteRevision(
  actual: string | undefined,
  expected: string,
) {
  if (actual !== expected) {
    throw new ConflictException({
      code: 'INTERRUPTION_QUOTE_CHANGED',
      message:
        'Le devis ne correspond plus à la position, au trajet ou au tarif. Actualisez le montant avant de confirmer. Aucun nouveau tarif enregistré.',
    });
  }
}

/** Do not expose internal provenance in the existing mobile response contract. */
export function publicDriverInterruptionQuote(
  quote: DriverInterruptionStoredQuote,
): InterruptionFareQuote {
  const response = { ...quote };
  delete response.locationRevision;
  return response;
}
