import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ONGOING_DRIVER_POSITION_SQL, ONGOING_DRIVER_POSITION_TIME_SQL } from '../trip-requests/dispatch/driver-location-policy';

export const FIELD_ZONE_RADIUS_METERS = 5000;
export const FIELD_LOCATION_MAX_AGE_SECONDS = 120;
export type FieldCoverage = { latitude: number; longitude: number; radiusMeters: 5000 };

export function fieldCoverage(point: { latitude: number; longitude: number } | null): FieldCoverage | null {
  if (point === null) return null;
  if (!point || !Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180) {
    throw new BadRequestException('Point géographique invalide');
  }
  return { latitude: point.latitude, longitude: point.longitude, radiusMeters: FIELD_ZONE_RADIUS_METERS };
}

/** Own referrals only, including every matching driver (no pagination). Pick the newest fix
 * BEFORE filtering the radius: an older nearby fix must never override a newer outside fix. */
export async function fieldZoneDrivers(manager: EntityManager, agentId: string, coverage: FieldCoverage) {
  return manager.query(`WITH located AS (
    SELECT u.id AS "userId", COALESCE(u."firstName", '') AS "firstName",
      CASE WHEN COALESCE(u."lastName", '') = '' THEN '' ELSE upper(left(u."lastName",1)) || '.' END AS "lastNameInitial",
      ${ONGOING_DRIVER_POSITION_SQL} AS position,
      ${ONGOING_DRIVER_POSITION_TIME_SQL} AS "recordedAt"
    FROM referral_profiles r
    JOIN users u ON u.id=r."userId"
    LEFT JOIN driver_dispatch_presence p ON p."driverId"=u.id
    LEFT JOIN LATERAL (
      SELECT t."currentLocation", t."lastLocationUpdateAt" FROM trips t
      WHERE t."driverId"=u.id AND t.status='ongoing' AND t."currentLocation" IS NOT NULL
      ORDER BY t."lastLocationUpdateAt" DESC NULLS LAST, t.id DESC LIMIT 1
    ) t ON true
    WHERE r."referredByUserId"=$1 AND u.role='driver' AND u."isActive"=true AND u.status='active'
      AND p."discoveryEnabled" IS DISTINCT FROM false
      AND (p."discoveryEnabled" IS TRUE OR t."currentLocation" IS NOT NULL)
      AND EXISTS (SELECT 1 FROM vehicles v WHERE v."ownerId"=u.id AND v."isActive"=true)
      AND (SELECT k.status FROM kyc_documents k WHERE k."userId"=u.id ORDER BY k."createdAt" DESC,k.id DESC LIMIT 1)='approved'
  ) SELECT "userId", "firstName", "lastNameInitial",
    round(ST_Y(position::geometry)::numeric,2)::float8 AS latitude,
    round(ST_X(position::geometry)::numeric,2)::float8 AS longitude, "recordedAt"
  FROM located WHERE position IS NOT NULL
    AND "recordedAt" >= now() - ($5 * interval '1 second') AND "recordedAt" <= now()
    AND ST_DWithin(position, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, $4)
  ORDER BY "userId"`, [agentId, coverage.longitude, coverage.latitude, FIELD_ZONE_RADIUS_METERS, FIELD_LOCATION_MAX_AGE_SECONDS]);
}
