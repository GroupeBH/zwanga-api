import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { latestDriverPositionSql } from '../request-proximity';
import { requestVehicleTypesSql } from '../request-vehicle-types';
import { USABLE_DRIVER_LOCATION_SQL } from './driver-location-policy';
import { NEARBY_DRIVER_RADIUS_METERS } from './nearby-driver-policy';

/** Demand is aggregated on a ~1.1 km grid: a zone never reveals a pickup address or a passenger. */
export const DEMAND_ZONE_GRID_DEGREES = 0.01;
export const DEMAND_ZONE_RADIUS_METERS = 800;
export const DEMAND_ZONE_WINDOW_MINUTES = 60;
export const DEMAND_ZONE_SEARCH_RADIUS_METERS = 30_000;
export const DEMAND_ZONE_DRIVER_RADIUS_METERS = 2_500;
export const DEMAND_ZONE_LIMIT = 30;

export type DemandZoneLevel = 'low' | 'medium' | 'high';

export interface DemandZoneRow {
  latitude: number | string;
  longitude: number | string;
  recentRequests: number | string;
  waitingRequests: number | string;
  nearbyDrivers: number | string;
  distanceMeters: number | string;
}

/** Waiting requests are orders a driver can still receive; recent ones show where demand appears. */
export function demandZoneLevel(recentRequests: number, waitingRequests: number, nearbyDrivers: number): DemandZoneLevel {
  const demand = recentRequests + waitingRequests;
  // Drivers already on site absorb part of the demand: do not send everyone to the same place.
  const unserved = demand - nearbyDrivers;
  if (demand >= 6 && unserved >= 3) return 'high';
  if (demand >= 3 && unserved >= 1) return 'medium';
  return 'low';
}

export function toDemandZone(row: DemandZoneRow) {
  const latitude = Number(Number(row.latitude).toFixed(4));
  const longitude = Number(Number(row.longitude).toFixed(4));
  const recentRequests = Number(row.recentRequests);
  const waitingRequests = Number(row.waitingRequests);
  const nearbyDrivers = Number(row.nearbyDrivers);
  const distanceMeters = Math.round(Number(row.distanceMeters));
  return {
    id: `${latitude}:${longitude}`,
    latitude,
    longitude,
    radiusMeters: DEMAND_ZONE_RADIUS_METERS,
    level: demandZoneLevel(recentRequests, waitingRequests, nearbyDrivers),
    recentRequests,
    waitingRequests,
    nearbyDrivers,
    distanceMeters,
    // Inside the reception radius the driver already receives this zone's orders.
    withinReceptionRadius: distanceMeters <= NEARBY_DRIVER_RADIUS_METERS,
    approachMeters: Math.max(0, distanceMeters - NEARBY_DRIVER_RADIUS_METERS),
  };
}

const levelRank: Record<DemandZoneLevel, number> = { high: 0, medium: 1, low: 2 };

/**
 * Zones around the driver where passengers are ordering now. Only requests this
 * driver could serve (vehicle type, not reserved for another driver) are counted.
 * Read-only: dispatch itself is unchanged and keeps using the driver's latest position.
 */
export async function driverDemandZones(
  manager: EntityManager,
  driverId: string,
  position?: { latitude: number; longitude: number },
) {
  const rows = await manager.transaction(async tx => {
    await tx.query("SET LOCAL statement_timeout = '2s'");
    return tx.query<(DemandZoneRow & { hasPosition: boolean; discoveryEnabled: boolean | null })[]>(`
      WITH me AS (
        SELECT COALESCE(
          CASE WHEN $2::float8 IS NOT NULL THEN ST_SetSRID(ST_MakePoint($3::float8, $2::float8), 4326)::geography END,
          ${latestDriverPositionSql('$1')}) AS position,
          (SELECT p."discoveryEnabled" = true OR (p."discoveryEnabled" IS NULL AND p."expiresAt" > now())
            FROM driver_dispatch_presence p WHERE p."driverId" = $1::uuid) AS "discoveryEnabled"
      ), demand AS (
        SELECT ST_SnapToGrid(r."departurePoint"::geometry, ${DEMAND_ZONE_GRID_DEGREES}) AS cell,
          count(DISTINCT r."passengerId") FILTER (
            WHERE r."createdAt" > now() - interval '${DEMAND_ZONE_WINDOW_MINUTES} minutes') AS recent,
          count(*) FILTER (WHERE r.status IN ('pending','offers_received') AND r."selectedDriverId" IS NULL
            AND r."tripId" IS NULL AND r."departureDateMax" > now()) AS waiting
        FROM trip_requests r CROSS JOIN me
        WHERE me.position IS NOT NULL AND r."departurePoint" IS NOT NULL
          -- Indexed bound covering both recent requests and those still open.
          AND r."departureDateMax" > now() - interval '${DEMAND_ZONE_WINDOW_MINUTES} minutes'
          -- Rides to take now, not reservations for later.
          AND r."departureDateMin" <= now() + interval '${DEMAND_ZONE_WINDOW_MINUTES} minutes'
          AND (r."createdAt" > now() - interval '${DEMAND_ZONE_WINDOW_MINUTES} minutes'
            OR (r.status IN ('pending','offers_received') AND r."selectedDriverId" IS NULL AND r."tripId" IS NULL
              AND r."departureDateMax" > now()))
          AND r."passengerId"::text <> $1::text
          AND (r."targetDriverId" IS NULL OR r."targetDriverId" = $1::uuid)
          AND EXISTS (SELECT 1 FROM vehicles v WHERE v."ownerId"::text = $1::text AND v."isActive" = true
            AND v.type::text = ANY(${requestVehicleTypesSql('r')}))
          AND ST_DWithin(r."departurePoint", me.position, ${DEMAND_ZONE_SEARCH_RADIUS_METERS})
        GROUP BY 1
      )
      SELECT me.position IS NOT NULL AS "hasPosition", me."discoveryEnabled",
        ST_Y(d.cell)::float8 AS latitude, ST_X(d.cell)::float8 AS longitude,
        d.recent::int AS "recentRequests", d.waiting::int AS "waitingRequests",
        ST_Distance(ST_SetSRID(d.cell, 4326)::geography, me.position)::float8 AS "distanceMeters",
        (SELECT count(*)::int FROM driver_dispatch_presence p
          WHERE p."driverId" <> $1::uuid AND ${USABLE_DRIVER_LOCATION_SQL}
            AND p."updatedAt" > now() - interval '30 minutes'
            AND ST_DWithin(p.position, ST_SetSRID(d.cell, 4326)::geography, ${DEMAND_ZONE_DRIVER_RADIUS_METERS})) AS "nearbyDrivers"
      FROM me LEFT JOIN demand d ON d.waiting >= 1 OR d.recent >= 2
      ORDER BY (d.recent + d.waiting) DESC NULLS LAST, "distanceMeters" LIMIT ${DEMAND_ZONE_LIMIT}`,
      [driverId, position?.latitude ?? null, position?.longitude ?? null]);
  });
  if (!rows[0]?.hasPosition) {
    throw new BadRequestException({
      code: 'DRIVER_POSITION_REQUIRED',
      message: 'Activez la localisation pour voir les zones où les passagers commandent.',
    });
  }
  const zones = rows.filter(row => row.latitude !== null).map(toDemandZone)
    .sort((a, b) => levelRank[a.level] - levelRank[b.level] ||
      b.recentRequests + b.waitingRequests - (a.recentRequests + a.waitingRequests) ||
      a.distanceMeters - b.distanceMeters);
  return {
    generatedAt: new Date().toISOString(),
    windowMinutes: DEMAND_ZONE_WINDOW_MINUTES,
    receptionRadiusMeters: NEARBY_DRIVER_RADIUS_METERS,
    searchRadiusMeters: DEMAND_ZONE_SEARCH_RADIUS_METERS,
    // false: the driver sees the zones but must go online to receive their orders.
    receivingOrders: rows[0].discoveryEnabled === true,
    zones,
  };
}
