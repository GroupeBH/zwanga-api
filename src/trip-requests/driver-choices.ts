import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { DriverChoiceQuery } from './dto/driver-choice.dto';
import {
  ELIGIBLE_DRIVER_ACCOUNT_SQL,
  NEARBY_DRIVER_RADIUS_METERS,
} from './dispatch/nearby-driver-policy';
import { USABLE_DRIVER_LOCATION_SQL } from './dispatch/driver-location-policy';
import { resolveRequestVehicleTypes } from './request-vehicle-types';
import { driverScheduleConflictSql } from './dispatch/driver-schedule-policy';
import type { VehicleType } from '../vehicles/entities/vehicle.entity';

export interface DriverChoiceRow {
  id: string;
  name: string;
  vehicleType: VehicleType;
  vehicle: string;
  distanceKm: string | null;
  hasTransportedPassenger: boolean;
  sectorTripCount: number;
}

export function driverChoiceWindow(
  query: DriverChoiceQuery,
): [string | null, string | null] {
  if (
    query.departureDateMin === undefined &&
    query.departureDateMax === undefined
  )
    return [null, null];
  const min = Date.parse(query.departureDateMin ?? ''),
    max = Date.parse(query.departureDateMax ?? '');
  if (
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min >= max ||
    max <= Date.now()
  )
    throw new BadRequestException('Choisissez un créneau de départ à venir.');
  return [new Date(min).toISOString(), new Date(max).toISOString()];
}

/** Public choice data only: never expose phone, push token or exact driver coordinates. */
export async function findDriverChoices(
  manager: EntityManager,
  passengerId: string,
  query: DriverChoiceQuery,
  targetId?: string,
) {
  const window = driverChoiceWindow(query);
  const search = query.search?.trim().toLowerCase() ?? '';
  if (search && search.length < 2) return [];
  const pattern = '%' + search.replace(/[!%_]/g, '!$&') + '%';
  return manager.query<DriverChoiceRow[]>(
    `SELECT u.id, concat_ws(' ', u."firstName", u."lastName") AS name,
      v.type AS "vehicleType",
      concat_ws(' ', v.brand, v.model, v.color) AS vehicle,
      round((ST_Distance(p.position, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography) / 100.0)::numeric) / 10.0 AS "distanceKm",
      EXISTS (SELECT 1 FROM bookings history JOIN trips past ON past.id = history."tripId"
        WHERE history."passengerId"=$1::uuid AND past."driverId"=u.id AND past.status='completed'
          AND history.status='completed' AND history."pickedUp"=true AND history."droppedOff"=true) AS "hasTransportedPassenger",
      (SELECT count(*)::int FROM trips sector WHERE sector."driverId"=u.id AND sector.status='completed'
        AND sector."completedAt" >= now() - interval '30 days' AND sector."completedAt" <= now()
        AND ST_DWithin(sector."departurePoint", ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, $9)
        AND EXISTS (SELECT 1 FROM bookings carried WHERE carried."tripId"=sector.id AND carried.status='completed'
          AND carried."pickedUp"=true AND carried."droppedOff"=true)) AS "sectorTripCount"
    FROM driver_dispatch_presence p JOIN users u ON u.id = p."driverId"
    JOIN LATERAL (SELECT v.* FROM vehicles v WHERE v."ownerId" = u.id AND v."isActive" = true AND v.type::text = ANY($4::text[])
      AND (CASE WHEN v.id = p."vehicleId" THEN p.seats WHEN v.type = 'motorcycle_2_wheels' THEN 2
        WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 4 END) >= $5
      ORDER BY (v.id = p."vehicleId") DESC, v."updatedAt" DESC, v.id LIMIT 1) v ON true
    WHERE u.id <> $1::uuid AND ${USABLE_DRIVER_LOCATION_SQL} AND ${ELIGIBLE_DRIVER_ACCOUNT_SQL}
      AND NOT ${driverScheduleConflictSql('p."driverId"', 'COALESCE($10::timestamptz, now())', "COALESCE($11::timestamptz, now()) + interval '2 hours'")}
      AND (CASE WHEN v.id = p."vehicleId" THEN p.seats WHEN v.type = 'motorcycle_2_wheels' THEN 2
        WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 4 END) >= $5
      AND NOT EXISTS (SELECT 1 FROM trip_request_dispatch_offers o WHERE o."driverId" = u.id AND o.status = 'pending' AND o."expiresAt" > now())
      AND ($6::uuid IS NULL OR u.id = $6::uuid)
      AND ($7 = '' OR lower(concat_ws(' ', u."firstName", u."lastName")) LIKE $8 ESCAPE '!' OR u.id::text = $7)
      AND ST_DWithin(p.position, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography, $9)
    ORDER BY "hasTransportedPassenger" DESC, "sectorTripCount" DESC,
      ST_Distance(p.position, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography), u.id LIMIT 20`,
    [
      passengerId,
      query.longitude,
      query.latitude,
      resolveRequestVehicleTypes(query),
      query.seats,
      targetId ?? null,
      search,
      pattern,
      NEARBY_DRIVER_RADIUS_METERS,
      ...window,
    ],
  );
}

export async function validateTargetDriver(
  manager: EntityManager,
  passengerId: string,
  targetId: string | null | undefined,
  query: DriverChoiceQuery,
) {
  if (!targetId) return;
  if (
    targetId === passengerId ||
    !(await findDriverChoices(manager, passengerId, query, targetId)).length
  )
    throw new BadRequestException({
      code: 'TARGET_DRIVER_UNAVAILABLE',
      message:
        'Ce conducteur ne peut pas recevoir cette commande à cet horaire. Choisissez un autre horaire ou cherchez d’autres conducteurs.',
    });
}
