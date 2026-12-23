import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { lockTripBookingCreation } from '../../bookings/bookable-trip-transaction';
import { enqueueTransactionalNotifications } from '../../notifications/transactional-notification';
import { OngoingTripExpiryRepository } from './ongoing-trip-expiry.repository';
import { deferUnsafeOngoingExpiry } from './ongoing-expiry-review';
import {
  isShortRoadDistance,
  ONGOING_EXPIRY_AGE_MS,
  ONGOING_EXPIRY_BATCH,
  ONGOING_EXPIRY_REASON,
  EMPTY_ONGOING_EXPIRY_AGE_MS,
  EMPTY_ONGOING_EXPIRY_REASON,
  type OngoingExpiryCandidate,
} from './ongoing-trip-expiry.policy';

// Use the same predicate at claim time and, authoritatively, after booking locks.
// A pending/accepted booking is a passenger even before boarding. An active or
// missing linked request is not proof that the ride is empty (fail closed).
const emptyTripPredicate = `NOT EXISTS (
  SELECT 1 FROM bookings b WHERE b."tripId"=t.id
    AND b.status IN ('pending','accepted','boarding_uncertain')
    AND b."droppedOff"=false AND b."droppedOffAt" IS NULL
    AND b."droppedOffConfirmedByPassenger"=false AND b."droppedOffConfirmedAt" IS NULL
) AND (t."tripRequestId" IS NULL OR EXISTS (
  SELECT 1 FROM trip_requests r WHERE r.id=CASE
    WHEN t."tripRequestId" ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    THEN t."tripRequestId"::uuid END
    AND r.status IN ('cancelled','expired')
))`;

// Only an explicit pause can enter the expiry flow from "upcoming". A new
// publication must never be mistaken for a stopped journey.
const trackedState = `(t.status='ongoing' OR (t.status='upcoming' AND
  t."startedAt" IS NOT NULL AND t."ongoingExpiryAnchorAt" IS NOT NULL))`;
const ageAnchor = 'COALESCE(t."ongoingExpiryAnchorAt",t."startedAt",t."departureDate")';

@Injectable()
export class TypeOrmOngoingTripExpiryRepository extends OngoingTripExpiryRepository {
  constructor(private readonly db: DataSource) {
    super();
  }

  async claim(now: Date): Promise<OngoingExpiryCandidate[]> {
    // The marker is transaction-local and bound to this random lease. During
    // rollout the database skips claims made with the legacy 30 km policy.
    return this.db.query(
      `WITH candidates AS (
      SELECT t.id, CASE WHEN ${emptyTripPredicate} THEN 'empty' ELSE 'short' END AS rule
      FROM trips t WHERE ${trackedState} AND t."expiredAt" IS NULL
        AND ${ageAnchor} < $6::timestamp
        AND (${ageAnchor} < $1::timestamp OR (${emptyTripPredicate}))
        AND t."ongoingExpiryNextCheckAt" <= $2
      ORDER BY t."ongoingExpiryNextCheckAt", t.id LIMIT $3 FOR UPDATE OF t SKIP LOCKED
    ), claimed AS (UPDATE trips t SET "ongoingExpiryNextCheckAt"=$4,
      "ongoingExpiryLease"=set_config('zwanga.expiry_claim_v2',$5::text,true)::uuid
      FROM candidates c WHERE t.id=c.id
      RETURNING t.id,t."driverId",t."tripRequestId",
        ST_AsGeoJSON(t."departurePoint")::json AS "departurePoint",
        ST_AsGeoJSON(t."arrivalPoint")::json AS "arrivalPoint",
        t."departureDate"::text AS "departureVersion", ${ageAnchor}::text AS "startVersion",
        t.status AS "runStatus",
        t."ongoingExpiryLease" AS lease,c.rule) SELECT * FROM claimed`,
      [
        new Date(now.getTime() - ONGOING_EXPIRY_AGE_MS).toISOString(),
        now,
        ONGOING_EXPIRY_BATCH,
        new Date(now.getTime() + 10 * 60_000),
        randomUUID(),
        new Date(now.getTime() - EMPTY_ONGOING_EXPIRY_AGE_MS).toISOString(),
      ],
    );
  }

  async defer(candidate: OngoingExpiryCandidate, now: Date): Promise<void> {
    // Provider failures, incomplete routes and long rides stay untouched. Retry hourly.
    await this.db.query(
      `UPDATE trips t SET "ongoingExpiryNextCheckAt"=$3,"ongoingExpiryLease"=NULL
      WHERE id=$1 AND "ongoingExpiryLease"=$2 AND ${trackedState}`,
      [candidate.id, candidate.lease, new Date(now.getTime() + 60 * 60_000)],
    );
  }

  async expire(
    candidate: OngoingExpiryCandidate,
    roadMeters: number,
    now: Date,
  ): Promise<boolean> {
    if (!isShortRoadDistance(roadMeters)) return false;
    return this.expireLocked(candidate, roadMeters, now);
  }

  async expireEmpty(
    candidate: OngoingExpiryCandidate,
    now: Date,
  ): Promise<boolean> {
    return this.expireLocked(candidate, null, now);
  }

  private async expireLocked(
    candidate: OngoingExpiryCandidate,
    roadMeters: number | null,
    now: Date,
  ): Promise<boolean> {
    const empty = roadMeters === null;
    const age = empty ? EMPTY_ONGOING_EXPIRY_AGE_MS : ONGOING_EXPIRY_AGE_MS;
    const reason = empty ? EMPTY_ONGOING_EXPIRY_REASON : ONGOING_EXPIRY_REASON;
    return this.db.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout='1s'");
      await manager.query("SET LOCAL statement_timeout='5s'");
      // Dispatch takes request -> trip gate -> trip -> bookings. Keep that order.
      if (candidate.tripRequestId)
        await manager.query(
          'SELECT id FROM trip_requests WHERE id=$1::uuid FOR UPDATE',
          [candidate.tripRequestId],
        );
      await lockTripBookingCreation(manager, candidate.id);
      const [trip] = await manager.query(
        `SELECT id FROM trips t WHERE id=$1
        AND ${trackedState} AND t.status=$10 AND "expiredAt" IS NULL AND "ongoingExpiryLease"=$2
        AND ${ageAnchor} < $3::timestamp AND "departureDate"=$4::timestamp
        AND ${ageAnchor} = $5::timestamp
        AND "tripRequestId" IS NOT DISTINCT FROM $6::varchar
        AND CASE WHEN $9 THEN true ELSE (
          ST_Equals("departurePoint"::geometry,ST_SetSRID(ST_GeomFromGeoJSON($7),4326))
          AND ST_Equals("arrivalPoint"::geometry,ST_SetSRID(ST_GeomFromGeoJSON($8),4326))) END
        FOR UPDATE`,
        [
          candidate.id,
          candidate.lease,
          new Date(now.getTime() - age).toISOString(),
          candidate.departureVersion,
          candidate.startVersion,
          candidate.tripRequestId,
          JSON.stringify(candidate.departurePoint),
          JSON.stringify(candidate.arrivalPoint),
          empty,
          candidate.runStatus ?? 'ongoing',
        ],
      );
      if (!trip) return false;
      // Competing boarding/dropoff updates must finish before the final predicates run.
      await manager.query(
        'SELECT id FROM bookings WHERE "tripId"=$1 ORDER BY id FOR UPDATE',
        [candidate.id],
      );
      if (await deferUnsafeOngoingExpiry(manager, candidate, now)) return false;
      if (empty) {
        const [confirmed] = await manager.query(
          `SELECT t.id FROM trips t WHERE t.id=$1 AND (${emptyTripPredicate})`,
          [candidate.id],
        );
        if (!confirmed) return false;
      }
      const passengers: { passengerId: string }[] = await manager.query(
        `WITH expired AS (UPDATE bookings
        SET status='expired',"arrivalPrompt"=NULL,"updatedAt"=$2
        WHERE "tripId"=$1 AND status IN ('pending','accepted','boarding_uncertain')
          AND "droppedOff"=false AND "droppedOffAt" IS NULL
          AND "droppedOffConfirmedByPassenger"=false AND "droppedOffConfirmedAt" IS NULL
        RETURNING "passengerId") SELECT * FROM expired`,
        [candidate.id, now.toISOString()],
      );
      await manager.query(
        `UPDATE trips SET status='expired',"expiredAt"=$2::timestamptz,
        "expirationReason"=$3,"expiryRoadDistanceMeters"=$4,"ongoingExpiryLease"=NULL,"updatedAt"=($2::timestamptz AT TIME ZONE 'UTC')
        WHERE id=$1`,
        [candidate.id, now, reason, roadMeters],
      );
      let requests: { passengerId: string }[] = [];
      if (candidate.tripRequestId)
        requests = await manager.query(
          `WITH expired AS (UPDATE trip_requests
        SET status='expired',"updatedAt"=$3 WHERE id=$1::uuid AND "tripId"=$2
        AND status='driver_selected' RETURNING "passengerId") SELECT * FROM expired`,
          [candidate.tripRequestId, candidate.id, now.toISOString()],
        );
      const recipients = [
        ...new Set([
          candidate.driverId,
          ...passengers.map((p) => p.passengerId),
          ...requests.map((r) => r.passengerId),
        ]),
      ];
      for (let offset = 0; offset < recipients.length; offset += 100) {
        await enqueueTransactionalNotifications(
          manager,
          recipients.slice(offset, offset + 100).map((userId) => ({
            userId,
            eventKey: `trip-expiry:v1:${candidate.id}:${userId}`,
            title: 'Trajet expiré',
            body:
              (empty
                ? 'Ce trajet est resté ouvert plus de 5 heures sans réservation ni demande active.'
                : 'Ce trajet de moins de 25 km est resté ouvert plus de 24 heures.') +
              ' Il a été expiré sans valider de dépose ni déclencher de paiement. Contactez le support en cas de besoin.',
            data: {
              type: 'trip_expired',
              tripId: candidate.id,
              reason,
            },
          })),
        );
      }
      // No arrival, capture or refund. Cash SQL triggers may release an UNBOARDED
      // reservation's commission hold; boarded/paid bookings were fenced above.
      return true;
    });
  }
}
