import type { TripRequest } from '../entities/trip-request.entity';
import { requestVehicleTypes } from '../request-vehicle-types';

export function changesDriverSearch(before: TripRequest, after: TripRequest): boolean {
  const criteria = (request: TripRequest) => [
    request.departureDateMin, request.departureDateMax,
    request.departurePoint?.coordinates, request.arrivalPoint?.coordinates,
    request.numberOfSeats, requestVehicleTypes(request).sort(),
  ];
  return JSON.stringify(criteria(before)) !== JSON.stringify(criteria(after));
}

// Internal SQL expressions only. An expired invitation is reusable once per
// material edit. Driver refusals and passenger exclusions remain request-scoped.
export function unansweredBeforeEdit(offer: string, boundary: string) {
  return `(${boundary} IS NOT NULL AND ${offer}.status='expired' AND ${offer}.phase='driver'
    AND ${offer}."expiresAt" <= ${boundary} AND ${offer}."createdAt" < ${boundary}
    AND NOT EXISTS (SELECT 1 FROM driver_offers answer
      WHERE answer."tripRequestId"=${offer}."requestId" AND answer."driverId"=${offer}."driverId"))`;
}
