import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { databaseMigrations } from './migrations';
import { runLockedMigrations } from './migration-lock';
import { RideOnlineIndexes1780000182000 } from './migrations/1780000182000-RideOnlineIndexes';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('ride migrations on disposable PostgreSQL', () => {
  jest.setTimeout(120000);
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;

  beforeAll(async () => {
    db = await cluster.start();
    await db.query(`
      CREATE TABLE trip_requests (id uuid PRIMARY KEY, "tripId" text, "passengerId" uuid, status text,
        "deletedAt" timestamptz, "createdAt" timestamp, "selectedDriverId" text,
        "departureDateMax" timestamp, "immediateDispatch" boolean);
      CREATE TABLE bookings (id uuid PRIMARY KEY, "passengerId" uuid, "tripId" uuid,
        "pickedUpAt" timestamptz, "pickedUp" boolean);
      CREATE TABLE driver_trip_interruption_confirmations ("passengerId" uuid, "decisionAt" timestamp, decision text);
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE trips (id uuid PRIMARY KEY, status text, "startedAt" timestamp,
        "expiredAt" timestamp, "ongoingExpiryAnchorAt" timestamp, "ongoingExpiryLease" uuid);
      INSERT INTO trips (id, status, "startedAt") VALUES (gen_random_uuid(), 'ongoing', now() - interval '2 days');
      CREATE TABLE support_tickets (id uuid PRIMARY KEY);
      CREATE TABLE notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "createdAt" timestamp, "userId" uuid, data jsonb);
    `);
    const migrations = databaseMigrations.filter(m => {
      const time = Number(m.name.slice(-13));
      return time >= 1780000175000 && time <= 1780000183000;
    });
    expect(migrations).toHaveLength(9);
    db.setOptions({ migrations, migrationsTransactionMode: 'each' });
    await (db as any).buildMetadatas();
  });
  afterAll(() => cluster.stop());

  it('keeps notification writes available, validates the constraint and resumes online indexing', async () => {
    const migration = db.createQueryRunner();
    const writer = db.createQueryRunner();
    await migration.connect();
    await writer.connect();
    try {
      await writer.query("SET lock_timeout='250ms'");
      // Leave the rescue migration transaction open while a second session writes.
      for (const m of db.migrations.slice(0, 6)) {
        await migration.startTransaction();
        await m.up(migration);
        if (m.constructor.name === 'GuestTripRequests1780000175000') {
          await migration.query(`WITH r AS (
            INSERT INTO trip_requests (id, "tripId", "passengerId", status, "isGuestRide")
            VALUES (gen_random_uuid(),gen_random_uuid()::text,gen_random_uuid(),'driver_selected',true)
            RETURNING *
          ) INSERT INTO bookings (id,"tripId","passengerId") SELECT gen_random_uuid(), "tripId"::uuid, "passengerId" FROM r`);
        }
        if (m.constructor.name === 'RescueSupport1780000179000') {
          await writer.query('INSERT INTO notifications DEFAULT VALUES');
        }
        await migration.commitTransaction();
      }
      expect(await writer.query('SELECT count(*)::int AS n FROM notifications')).toEqual([{ n: 1 }]);
      await migration.startTransaction();
      await db.migrations[6].up(migration);
      await migration.commitTransaction();
      expect(await writer.query('SELECT "isGuestRide" FROM bookings')).toEqual([{ isGuestRide: true }]);
      expect(await writer.query("SELECT convalidated FROM pg_constraint WHERE conname='CHK_guest_booking_contact'"))
        .toEqual([{ convalidated: true }]);

      const online = new RideOnlineIndexes1780000182000();
      const settings = () => migration.query("SELECT current_setting('lock_timeout'), current_setting('statement_timeout') AS timeout");
      const prior = await settings();
      // Simulate an interrupted build with a real failed concurrent index.
      await writer.query('INSERT INTO notifications DEFAULT VALUES');
      await expect(migration.query(`CREATE UNIQUE INDEX CONCURRENTLY "IDX_notifications_rescue_support"
        ON notifications ((1))`)).rejects.toMatchObject({ code: '23505' });
      expect(await writer.query(`SELECT indisvalid FROM pg_index
        WHERE indexrelid='"IDX_notifications_rescue_support"'::regclass`)).toEqual([{ indisvalid: false }]);
      await online.up(migration);
      await online.up(migration);
      expect(await settings()).toEqual(prior);
      const valid = await writer.query(`SELECT count(*)::int AS n FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid
        WHERE indisvalid AND c.relname IN ('IDX_notifications_rescue_support','guest_ride_pickups',
          'IDX_guest_request_trip','rescue_recent_stops')`);
      expect(valid).toEqual([{ n: 4 }]);
      await online.down(migration);
      for (const m of db.migrations.slice(0, 7).reverse()) {
        await migration.startTransaction();
        await m.down!(migration);
        await migration.commitTransaction();
      }
    } finally {
      if (migration.isTransactionActive) await migration.rollbackTransaction();
      await writer.release();
      await migration.release();
    }
    const other = db.createQueryRunner();
    try {
      await other.query("SELECT pg_advisory_lock(hashtext('zwanga:typeorm_migrations'))");
      await expect(runLockedMigrations(db)).rejects.toThrow('MIGRATION_ALREADY_RUNNING');
    } finally {
      await other.query("SELECT pg_advisory_unlock(hashtext('zwanga:typeorm_migrations'))");
      await other.release();
    }
    expect(await runLockedMigrations(db)).toHaveLength(9);
    const anchors = () => db.query('SELECT "ongoingExpiryAnchorAt"::text AS anchor FROM trips');
    const first = await anchors();
    expect(first).toEqual([{ anchor: expect.any(String) }]);
    expect(await runLockedMigrations(db)).toHaveLength(0);
    expect(await anchors()).toEqual(first);
  });
});
