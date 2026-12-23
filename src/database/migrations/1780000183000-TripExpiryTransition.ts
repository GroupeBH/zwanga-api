import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

/**
 * Legacy publishers kept startedAt when pausing and resuming. Anchor only
 * the expiry clock. The real departure, GPS evidence and fares never change.
 */
export class TripExpiryTransition1780000183000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query("SET LOCAL statement_timeout='5s'");
    await runner.query(`CREATE FUNCTION zwanga_trip_expiry_transition()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status IS DISTINCT FROM NEW.status
          AND OLD.status IN ('ongoing','upcoming') AND NEW.status IN ('ongoing','upcoming')
          AND OLD."startedAt" IS NOT NULL AND NEW."startedAt" IS NOT NULL THEN
          IF NEW."ongoingExpiryAnchorAt" IS NULL
            OR OLD."ongoingExpiryAnchorAt" IS NOT DISTINCT FROM NEW."ongoingExpiryAnchorAt" THEN
            NEW."ongoingExpiryAnchorAt" := clock_timestamp() AT TIME ZONE 'UTC';
          END IF;
          NEW."ongoingExpiryLease" := NULL;
        END IF;
        -- An old worker may still wake up, but must never receive this row.
        IF NEW."ongoingExpiryLease" IS NOT NULL
          AND NEW."ongoingExpiryLease" IS DISTINCT FROM OLD."ongoingExpiryLease"
          AND current_setting('zwanga.expiry_claim_v2', true)
            IS DISTINCT FROM NEW."ongoingExpiryLease"::text THEN
          RETURN NULL;
        END IF;
        RETURN NEW;
      END $$`);
    // Installing the trigger and invalidating outstanding leases commit together.
    // An old in-flight job must recheck its lease before touching bookings.
    await runner.query(`CREATE TRIGGER zwanga_trip_expiry_transition
      BEFORE UPDATE OF status, "ongoingExpiryLease" ON trips
      FOR EACH ROW EXECUTE FUNCTION zwanga_trip_expiry_transition()`);
    await runner.query(`UPDATE trips SET
      "ongoingExpiryAnchorAt" = COALESCE("ongoingExpiryAnchorAt", statement_timestamp() AT TIME ZONE 'UTC'),
      "ongoingExpiryLease" = NULL
      WHERE "expiredAt" IS NULL
        AND (status = 'ongoing' OR (status = 'upcoming' AND "startedAt" IS NOT NULL))
        AND ("ongoingExpiryAnchorAt" IS NULL OR "ongoingExpiryLease" IS NOT NULL)`);
  }

  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('DROP TRIGGER zwanga_trip_expiry_transition ON trips');
    await runner.query('DROP FUNCTION zwanga_trip_expiry_transition()');
  }
}
