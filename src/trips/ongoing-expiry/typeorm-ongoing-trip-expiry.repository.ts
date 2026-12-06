import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { lockTripBookingCreation } from '../../bookings/bookable-trip-transaction';
import { enqueueTransactionalNotifications } from '../../notifications/transactional-notification';
import { OngoingTripExpiryRepository } from './ongoing-trip-expiry.repository';
import {
  isShortRoadDistance,
  ONGOING_EXPIRY_AGE_MS,
  ONGOING_EXPIRY_BATCH,
  ONGOING_EXPIRY_REASON,
  type OngoingExpiryCandidate,
} from './ongoing-trip-expiry.policy';

@Injectable()
export class TypeOrmOngoingTripExpiryRepository extends OngoingTripExpiryRepository {
  constructor(private readonly db: DataSource) {
    super();
  }

  async claim(now: Date): Promise<OngoingExpiryCandidate[]> {
    // Fair, bounded SQL lease. Never retain a connection while Google is called.
    return this.db.query(
      `WITH candidates AS (
      SELECT id FROM trips WHERE status='ongoing' AND "expiredAt" IS NULL
        AND "departureDate" < $1 AND "ongoingExpiryNextCheckAt" <= $2
      ORDER BY "ongoingExpiryNextCheckAt", id LIMIT $3 FOR UPDATE SKIP LOCKED
    ), claimed AS (UPDATE trips t SET "ongoingExpiryNextCheckAt"=$4, "ongoingExpiryLease"=$5
      FROM candidates c WHERE t.id=c.id
      RETURNING t.id,t."driverId",t."tripRequestId",
        ST_AsGeoJSON(t."departurePoint")::json AS "departurePoint",
        ST_AsGeoJSON(t."arrivalPoint")::json AS "arrivalPoint",
        t."departureDate"::text AS "departureVersion", t."startedAt"::text AS "startVersion",
        t."ongoingExpiryLease" AS lease) SELECT * FROM claimed`,
      [
        new Date(now.getTime() - ONGOING_EXPIRY_AGE_MS).toISOString(),
        now,
        ONGOING_EXPIRY_BATCH,
        new Date(now.getTime() + 10 * 60_000),
        randomUUID(),
      ],
    );
  }

  async defer(candidate: OngoingExpiryCandidate, now: Date): Promise<void> {
    // Provider failures, incomplete routes and long rides stay untouched. Retry hourly.
    await this.db.query(
      `UPDATE trips SET "ongoingExpiryNextCheckAt"=$3,"ongoingExpiryLease"=NULL
      WHERE id=$1 AND "ongoingExpiryLease"=$2 AND status='ongoing'`,
      [candidate.id, candidate.lease, new Date(now.getTime() + 60 * 60_000)],
    );
  }

  async expire(
    candidate: OngoingExpiryCandidate,
    roadMeters: number,
    now: Date,
  ): Promise<boolean> {
    if (!isShortRoadDistance(roadMeters)) return false;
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
        `SELECT id FROM trips WHERE id=$1
        AND status='ongoing' AND "expiredAt" IS NULL AND "ongoingExpiryLease"=$2
        AND "departureDate" < $3 AND "departureDate"=$4::timestamp
        AND "startedAt" IS NOT DISTINCT FROM $5::timestamp
        AND "tripRequestId" IS NOT DISTINCT FROM $6::varchar
        AND ST_Equals("departurePoint"::geometry,ST_SetSRID(ST_GeomFromGeoJSON($7),4326))
        AND ST_Equals("arrivalPoint"::geometry,ST_SetSRID(ST_GeomFromGeoJSON($8),4326))
        FOR UPDATE`,
        [
          candidate.id,
          candidate.lease,
          new Date(now.getTime() - ONGOING_EXPIRY_AGE_MS).toISOString(),
          candidate.departureVersion,
          candidate.startVersion,
          candidate.tripRequestId,
          JSON.stringify(candidate.departurePoint),
          JSON.stringify(candidate.arrivalPoint),
        ],
      );
      if (!trip) return false;
      // Competing boarding/dropoff updates must finish before the final predicates run.
      await manager.query(
        'SELECT id FROM bookings WHERE "tripId"=$1 ORDER BY id FOR UPDATE',
        [candidate.id],
      );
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
        [candidate.id, now, ONGOING_EXPIRY_REASON, roadMeters],
      );
      if (candidate.tripRequestId)
        await manager.query(
          `UPDATE trip_requests
        SET status='expired',"updatedAt"=$3 WHERE id=$1::uuid AND "tripId"=$2
        AND status='driver_selected'`,
          [candidate.tripRequestId, candidate.id, now.toISOString()],
        );
      const recipients = [
        ...new Set([
          candidate.driverId,
          ...passengers.map((p) => p.passengerId),
        ]),
      ];
      for (let offset = 0; offset < recipients.length; offset += 100) {
        await enqueueTransactionalNotifications(
          manager,
          recipients.slice(offset, offset + 100).map((userId) => ({
            userId,
            eventKey: `trip-expiry:v1:${candidate.id}:${userId}`,
            title: 'Trajet expiré',
            body: 'Ce trajet de moins de 30 km est resté en cours plus de 24 heures après le départ prévu. Il a été expiré sans valider de dépose ni déclencher de paiement. Contactez le support en cas de besoin.',
            data: {
              type: 'trip_expired',
              tripId: candidate.id,
              reason: ONGOING_EXPIRY_REASON,
            },
          })),
        );
      }
      // No completedAt, arrival receipt, fare, settlement, refund or external transport.
      return true;
    });
  }
}
