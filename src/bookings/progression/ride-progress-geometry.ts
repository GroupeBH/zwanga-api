import type { Booking } from '../entities/booking.entity';
import {
  pointToCoordinate,
  isFreshLocationTimestamp,
} from '../../common/utils/tracking-coordinates';

// Structural coordinate type; domain decisions need no ORM dependency.
export type RideProgressPoint = { type: 'Point'; coordinates: number[] };
type Point = RideProgressPoint;

export function calculatePointDistanceMeters(
  first?: Point | null,
  second?: Point | null,
): number | null {
  const a = pointToCoordinate(first);
  const b = pointToCoordinate(second);
  if (!a || !b) {
    return null;
  }

  const earthRadiusMeters = 6371000;
  const toRadians = (value: number) => (value * Math.PI) / 180;
  const deltaLatitude = toRadians(b.latitude - a.latitude);
  const deltaLongitude = toRadians(b.longitude - a.longitude);
  const latitudeA = toRadians(a.latitude);
  const latitudeB = toRadians(b.latitude);

  const haversine =
    Math.sin(deltaLatitude / 2) * Math.sin(deltaLatitude / 2) +
    Math.cos(latitudeA) *
      Math.cos(latitudeB) *
      Math.sin(deltaLongitude / 2) *
      Math.sin(deltaLongitude / 2);

  return (
    earthRadiusMeters *
    2 *
    Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
  );
}

export function hasFreshGpsPair(booking: Booking, now = new Date()): boolean {
  return (
    Boolean(booking.trip?.currentLocation) &&
    Boolean(booking.passengerCurrentLocation) &&
    isFreshLocationTimestamp(booking.trip?.lastLocationUpdateAt, now) &&
    isFreshLocationTimestamp(booking.passengerLastLocationUpdateAt, now)
  );
}
