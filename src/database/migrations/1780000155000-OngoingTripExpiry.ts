import type { MigrationInterface, QueryRunner } from 'typeorm';

export class OngoingTripExpiry1780000155000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    if (q.isTransactionActive) await q.query("SET LOCAL lock_timeout='5s'");
    await q.query(
      `ALTER TYPE trips_status_enum ADD VALUE IF NOT EXISTS 'expired'`,
    );
    await q.query(`ALTER TABLE trips
      ADD COLUMN "expiredAt" timestamptz,
      ADD COLUMN "expirationReason" varchar(64),
      ADD COLUMN "expiryRoadDistanceMeters" double precision,
      ADD COLUMN "ongoingExpiryNextCheckAt" timestamptz NOT NULL DEFAULT '1970-01-01T00:00:00Z',
      ADD COLUMN "ongoingExpiryLease" uuid`);
    await q.query(`CREATE INDEX "IDX_trips_ongoing_expiry" ON trips ("ongoingExpiryNextCheckAt",id)
      INCLUDE ("departureDate") WHERE status='ongoing' AND "expiredAt" IS NULL`);
    // Expiry is terminal, including against old ORM entity snapshots held by a GPS request.
    await q.query(`CREATE FUNCTION preserve_expired_trip() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD."expiredAt" IS NOT NULL AND (
          NEW.status IS DISTINCT FROM OLD.status OR NEW."completedAt" IS DISTINCT FROM OLD."completedAt"
          OR NEW."expiredAt" IS DISTINCT FROM OLD."expiredAt") THEN
          RAISE EXCEPTION 'Expired trip cannot be reopened or completed' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`CREATE TRIGGER preserve_expired_trip BEFORE UPDATE ON trips
      FOR EACH ROW EXECUTE FUNCTION preserve_expired_trip()`);
    await q.query(`CREATE FUNCTION preserve_expired_trip_booking() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status='expired' AND (
          NEW.status IS DISTINCT FROM OLD.status OR NEW."droppedOff" IS DISTINCT FROM OLD."droppedOff"
          OR NEW."droppedOffAt" IS DISTINCT FROM OLD."droppedOffAt"
          OR NEW."droppedOffConfirmedByPassenger" IS DISTINCT FROM OLD."droppedOffConfirmedByPassenger"
          OR NEW."droppedOffConfirmedAt" IS DISTINCT FROM OLD."droppedOffConfirmedAt")
          AND EXISTS(SELECT 1 FROM trips WHERE id=OLD."tripId" AND "expiredAt" IS NOT NULL) THEN
          RAISE EXCEPTION 'Expired trip booking cannot be reopened or dropped off' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`CREATE TRIGGER preserve_expired_trip_booking BEFORE UPDATE ON bookings
      FOR EACH ROW EXECUTE FUNCTION preserve_expired_trip_booking()`);
  }
  async down(q: QueryRunner): Promise<void> {
    const [row] = await q.query(
      'SELECT EXISTS(SELECT 1 FROM trips WHERE "expiredAt" IS NOT NULL) AS used',
    );
    if (row.used)
      throw new Error(
        'Cannot remove expiry audit after it has been used; keep the additive migration.',
      );
    await q.query('DROP TRIGGER preserve_expired_trip_booking ON bookings');
    await q.query('DROP FUNCTION preserve_expired_trip_booking()');
    await q.query('DROP TRIGGER preserve_expired_trip ON trips');
    await q.query('DROP FUNCTION preserve_expired_trip()');
    await q.query('DROP INDEX "IDX_trips_ongoing_expiry"');
    await q.query(`ALTER TABLE trips DROP COLUMN "expiredAt", DROP COLUMN "expirationReason",
      DROP COLUMN "expiryRoadDistanceMeters", DROP COLUMN "ongoingExpiryNextCheckAt", DROP COLUMN "ongoingExpiryLease"`);
    // PostgreSQL enum values cannot be safely removed in place; retain the unused value.
  }
}
