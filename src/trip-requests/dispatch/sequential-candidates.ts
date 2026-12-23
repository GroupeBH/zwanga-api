import type { EntityManager } from 'typeorm';
import { TripRequest } from '../entities/trip-request.entity';
import { requestDriverVisibilitySql } from '../target-driver-policy';
import { ONGOING_DRIVER_POSITION_SQL, STALE_ONGOING_POSITION_RANK_SQL, STALE_PRESENCE_RANK_SQL } from './driver-location-policy';
import { ONGOING_ALERT_LOCATION_SQL, PRESENCE_ALERT_LOCATION_SQL } from './driver-alert-location-policy';
import { ELIGIBLE_DRIVER_ACCOUNT_SQL, NEARBY_DRIVER_RADIUS_METERS } from './nearby-driver-policy';
import { driverRequestConflictSql } from './driver-schedule-policy';
import { unansweredBeforeEdit } from './request-renewal';
import { requestVehicleTypes } from '../request-vehicle-types';

export interface QueueCandidate { driverId: string; vehicleId: string; seats: number; existingTripId: string | null }
/** Only discovery searches/ranks the area. Redis retains this bounded ordering. */
export function sequentialCandidates(manager: EntityManager, request: TripRequest): Promise<QueueCandidate[]> {
  return candidates(manager, request);
}

/** Skip occupied IDs cheaply, then validate just one locked Redis candidate.
 * Returning the checked ID even if ineligible lets the caller try the next without
 * re-running discovery. The caller holds a transaction until the outbox commits. */
export async function lockNextQueuedCandidate(manager: EntityManager, request: TripRequest,
  driverIds: string[]): Promise<{ driverId: string; candidate: QueueCandidate | null } | null> {
  return (await lockQueuedCandidates(manager, request, driverIds, 1))[0] ?? null;
}

/** Validate at most one wave in Redis order, under the same SQL driver locks.
 * Return rejected IDs too so stale cached entries cannot stall the next batch. */
export async function lockQueuedCandidates(manager: EntityManager, request: TripRequest,
  driverIds: string[], limit: number): Promise<{ driverId: string; candidate: QueueCandidate | null }[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 4) throw new Error('Candidate batch must contain 1 to 4 drivers');
  if (!driverIds.length) return [];
  const rows = await candidates(manager, request, [...new Set(driverIds)], limit);
  return rows.map(row => ({ driverId: row.driverId, candidate: row.vehicleId ? row : null }));
}

async function candidates(manager: EntityManager, request: TripRequest, driverIds?: string[], limit = 1): Promise<QueueCandidate[]> {
  if (!request.departurePoint) return [];
  // Keep the original indexed anti-join for unedited requests.
  const historyFilter = request.dispatchRenewedAt
    ? ' AND NOT ' + unansweredBeforeEdit('o', driverIds ? '$13::timestamptz' : '$11::timestamptz') : '';
  // MATERIALIZED + LIMIT keeps the costly vehicle/KYC/spatial checks downstream
  // of a bounded driver wave. Busy drivers are skipped using invitation indexes,
  // in Redis order, without doing those checks for the rest of the cached IDs.
  const queued = driverIds ? `queued_driver AS MATERIALIZED (
    SELECT driver.id, q.position FROM unnest($11::uuid[]) WITH ORDINALITY AS q(id, position)
    JOIN users driver ON driver.id = q.id
    WHERE NOT EXISTS (SELECT 1 FROM trip_request_dispatch_offers o WHERE o."requestId" = $7 AND o."driverId" = driver.id${historyFilter})
      AND NOT EXISTS (SELECT 1 FROM trip_request_dispatch_offers o WHERE o."driverId" = driver.id AND o.status = 'pending')
    ORDER BY q.position LIMIT $12 FOR NO KEY UPDATE OF driver SKIP LOCKED
  ),` : '';
  // Keep anti-joins inside each UNION branch: applying them to the combined
  // eligible set can repeatedly scan every pending offer for every candidate.
  // This is only discovery pruning; reservation still rechecks under SQL locks.
  const uninvited = (driver: string) => driverIds ? '' : `AND
    NOT EXISTS (SELECT 1 FROM trip_request_dispatch_offers o WHERE o."requestId" = $7 AND o."driverId" = ${driver}${historyFilter})
    AND NOT EXISTS (SELECT 1 FROM trip_request_dispatch_offers o WHERE o."driverId" = ${driver} AND o.status = 'pending')`;
  return manager.query(`WITH ${queued} eligible AS (
    SELECT p."driverId", v.id AS "vehicleId",
    CASE WHEN v.id = p."vehicleId" THEN p.seats WHEN v.type = 'motorcycle_2_wheels' THEN 2
      WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 4 END AS seats,
      NULL::uuid AS "existingTripId", p.position, ${STALE_PRESENCE_RANK_SQL} AS "stalePosition"
    FROM driver_dispatch_presence p
    JOIN LATERAL (SELECT * FROM vehicles v WHERE v."ownerId" = p."driverId" AND v."isActive" = true
      AND v.type::text = ANY($2::text[])
      AND (CASE WHEN v.id = p."vehicleId" THEN p.seats WHEN v.type = 'motorcycle_2_wheels' THEN 2
        WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 4 END) >= $3 ORDER BY (v.id = p."vehicleId") DESC, v.id LIMIT 1) v ON true
    WHERE ${PRESENCE_ALERT_LOCATION_SQL} AND p."driverId" <> $1
      ${uninvited('p."driverId"')}
      ${driverIds ? 'AND p."driverId" IN (SELECT id FROM queued_driver)' : ''}
      AND (CASE WHEN v.id = p."vehicleId" THEN p.seats WHEN v.type = 'motorcycle_2_wheels' THEN 2
        WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 4 END) >= $3
      AND ST_DWithin(p.position, ST_SetSRID(ST_MakePoint($4,$5),4326)::geography, $6)
      AND ${requestDriverVisibilitySql('$7', 'p."driverId"')}
      AND ${ELIGIBLE_DRIVER_ACCOUNT_SQL}
      AND NOT ${driverRequestConflictSql('p."driverId"', '$7::uuid')}

    UNION ALL
    SELECT t."driverId", v.id, t."availableSeats", t.id, ${ONGOING_DRIVER_POSITION_SQL}, ${STALE_ONGOING_POSITION_RANK_SQL}
    FROM trips t
    JOIN vehicles v ON v.id = t."vehicleId"::uuid AND v."ownerId" = t."driverId" AND v."isActive" = true
    LEFT JOIN driver_dispatch_presence p ON p."driverId" = t."driverId"
    WHERE t.status = 'ongoing' AND t."destinationReachedAt" IS NULL
      AND t."driverId" <> $1 AND v.type::text = ANY($2::text[]) AND t."availableSeats" >= $3 AND t."totalSeats" > 0
      ${uninvited('t."driverId"')}
      ${driverIds ? 'AND t."driverId" IN (SELECT id FROM queued_driver)' : ''}
      AND t."totalSeats" <= CASE WHEN v.type = 'motorcycle_2_wheels' THEN 2
        WHEN v.type = 'motorcycle_3_wheels' THEN 3 ELSE 20 END
      AND $8::timestamptz <= now() + interval '10 minutes' AND $9::numeric IS NOT NULL
      AND (t."isFree" = true OR (t."pricePerSeat" >= 0 AND t."pricePerSeat" <= $9
        AND (t."pricePerSeat" = 0 OR $10 = ANY(t."acceptedPaymentModes"))))
      AND p."discoveryEnabled" IS DISTINCT FROM false
      AND ${ONGOING_ALERT_LOCATION_SQL}
      AND ${ELIGIBLE_DRIVER_ACCOUNT_SQL.replaceAll('p."driverId"', 't."driverId"')}
      AND ${requestDriverVisibilitySql('$7', 't."driverId"')}
      AND ST_DWithin(${ONGOING_DRIVER_POSITION_SQL},
        ST_SetSRID(ST_MakePoint($4,$5),4326)::geography, $6)
    )
    ${driverIds ? `SELECT q.id AS "driverId", e."vehicleId", e.seats, e."existingTripId"
    FROM queued_driver q LEFT JOIN LATERAL (
      SELECT e.* FROM eligible e WHERE e."driverId" = q.id ORDER BY e."existingTripId" LIMIT 1
    ) e ON true ORDER BY q.position` : `SELECT e."driverId", e."vehicleId", e.seats, e."existingTripId"
    FROM eligible e
    ORDER BY e."stalePosition", ST_Distance(e.position, ST_SetSRID(ST_MakePoint($4,$5),4326)::geography), e."driverId", e."existingTripId"
    LIMIT 50`}`,
    [request.passengerId, requestVehicleTypes(request), request.numberOfSeats, ...request.departurePoint.coordinates,
      NEARBY_DRIVER_RADIUS_METERS, request.id, request.departureDateMin, request.maxPricePerSeat, request.paymentMode,
      ...(driverIds ? [driverIds, limit] : []), ...(request.dispatchRenewedAt ? [request.dispatchRenewedAt] : [])]);
}
