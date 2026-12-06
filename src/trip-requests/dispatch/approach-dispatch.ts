import { USABLE_DRIVER_LOCATION_SQL } from './driver-location-policy';

/** A driver entering a new area is matched again with the requests waiting there.
 * Bounded per driver: at most one search per minute, and only after a real move. */
export const APPROACH_SEARCH_MIN_MOVE_METERS = 1_000;
export const APPROACH_SEARCH_MIN_INTERVAL_SECONDS = 60;
/** Buffered or replayed GPS batches must not start a search from an old position. */
export const APPROACH_SEARCH_MAX_POSITION_AGE_MINUTES = 5;

type Queryable = { query<T = unknown>(sql: string, parameters?: unknown[]): Promise<T> };

/**
 * Records the position of the driver's last matching search and tells whether a
 * new one is due. Call after the position commit, outside its transaction: the
 * result is only a dispatch hint, never an authorisation, and a failure here must
 * never reject a GPS update. The first call only anchors the position.
 */
export async function claimApproachSearch(db: Queryable, driverId: string): Promise<boolean> {
  const rows = await db.query<{ anchored: boolean }[]>(`WITH previous AS (
      SELECT p."driverId", p."approachCheckedPosition" IS NOT NULL AS anchored
      FROM driver_dispatch_presence p
      WHERE p."driverId" = $1::uuid AND ${USABLE_DRIVER_LOCATION_SQL}
        AND p."updatedAt" > now() - interval '${APPROACH_SEARCH_MAX_POSITION_AGE_MINUTES} minutes'
        AND p."updatedAt" <= now() + interval '5 seconds'
        AND (p."approachCheckedPosition" IS NULL OR (
          p."approachCheckedAt" <= now() - interval '${APPROACH_SEARCH_MIN_INTERVAL_SECONDS} seconds'
          AND ST_Distance(p.position, p."approachCheckedPosition") >= ${APPROACH_SEARCH_MIN_MOVE_METERS}))
      FOR UPDATE
    ), claimed AS (
      UPDATE driver_dispatch_presence p
      SET "approachCheckedPosition" = p.position, "approachCheckedAt" = now()
      FROM previous WHERE p."driverId" = previous."driverId"
      RETURNING previous.anchored
    ) SELECT anchored FROM claimed`, [driverId]);
  return rows[0]?.anchored === true;
}
