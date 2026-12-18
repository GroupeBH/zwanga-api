import type { Point } from 'typeorm';

export const ONGOING_EXPIRY_AGE_MS = 24 * 60 * 60 * 1000;
export const EMPTY_ONGOING_EXPIRY_AGE_MS = 5 * 60 * 60 * 1000;
export const ONGOING_EXPIRY_BATCH = 20;
export const ONGOING_EXPIRY_REASON = 'short_ongoing_trip_over_24h';
export const EMPTY_ONGOING_EXPIRY_REASON = 'empty_ongoing_trip_over_5h';

export interface OngoingExpiryCandidate {
  id: string;
  driverId: string;
  tripRequestId: string | null;
  departurePoint: Point;
  arrivalPoint: Point;
  // Exact database values, including sub-millisecond precision, for the final fence.
  departureVersion: string;
  startVersion: string | null;
  runStatus?: 'ongoing' | 'upcoming';
  lease: string;
  // Claim-time hint only: the transaction must recheck passenger presence.
  rule: 'empty' | 'short';
}

export function isShortRoadDistance(meters: number): boolean {
  return Number.isFinite(meters) && meters > 0 && meters < 25_000;
}

export function validRoutePoint(
  point: Point | null | undefined,
): point is Point {
  const [lng, lat] = point?.coordinates ?? [];
  return (
    point?.type === 'Point' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    Math.abs(lng) <= 180 &&
    Math.abs(lat) <= 90
  );
}
