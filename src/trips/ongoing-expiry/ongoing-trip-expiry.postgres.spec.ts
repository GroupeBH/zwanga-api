import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { Notification } from '../../notifications/entities/notification.entity';
import { OngoingTripExpiry1780000155000 } from '../../database/migrations/1780000155000-OngoingTripExpiry';
import { TripLifecycleGuards1780000171000 } from '../../database/migrations/1780000171000-TripLifecycleGuards';
import { TripExpiryTransition1780000183000 } from '../../database/migrations/1780000183000-TripExpiryTransition';
import { TypeOrmOngoingTripExpiryRepository } from './typeorm-ongoing-trip-expiry.repository';
import {
  EMPTY_ONGOING_EXPIRY_AGE_MS,
  ONGOING_EXPIRY_AGE_MS,
} from './ongoing-trip-expiry.policy';
import { lockTripBookingCreation } from '../../bookings/bookable-trip-transaction';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
const now = new Date('2026-12-06T12:00:00Z');
(bin ? describe : describe.skip)(
  'ongoing trip expiry on isolated PostgreSQL/PostGIS',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource, repository: TypeOrmOngoingTripExpiryRepository;
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({
        entities: [
          new EntitySchema<any>({
            name: 'Notification',
            target: Notification,
            tableName: 'notifications',
            columns: {
              id: { type: 'uuid', primary: true, generated: 'uuid' },
              eventKey: { type: 'text', unique: true },
              userId: { type: 'uuid' },
              title: { type: 'text' },
              body: { type: 'text' },
              data: { type: 'jsonb' },
              fcmToken: { type: 'text' },
              isAutomatic: { type: 'boolean' },
              status: { type: 'text' },
              errorMessage: { type: 'text', nullable: true },
            },
          }),
        ],
      });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
      await db.synchronize();
      await db.query(`CREATE EXTENSION postgis;
      CREATE TYPE trips_status_enum AS ENUM ('upcoming','ongoing','completed','cancelled');
      CREATE TABLE trips(id uuid PRIMARY KEY,"driverId" uuid,"tripRequestId" varchar,
        status trips_status_enum NOT NULL DEFAULT 'ongoing',"departureDate" timestamp,"startedAt" timestamp,
        "completedAt" timestamp,"departurePoint" geography(Point,4326),"arrivalPoint" geography(Point,4326),
        "updatedAt" timestamp DEFAULT now());
      CREATE TABLE bookings(id uuid PRIMARY KEY,"tripId" uuid REFERENCES trips,"passengerId" uuid,
        status text DEFAULT 'accepted',"pickedUp" boolean DEFAULT false,
        "pickedUpAt" timestamp,"pickedUpConfirmedByPassenger" boolean DEFAULT false,"pickedUpConfirmedAt" timestamp,
        "paymentMode" text DEFAULT 'points',"paymentTransactionId" uuid,"paymentReference" text,
        "mixedPaymentAt" timestamptz,"mixedTokenAmount" numeric DEFAULT 0,
        "droppedOff" boolean DEFAULT false,"droppedOffAt" timestamp,
        "droppedOffConfirmedByPassenger" boolean DEFAULT false,"droppedOffConfirmedAt" timestamp,
        "arrivalPrompt" jsonb DEFAULT '{"state":"pending"}',"updatedAt" timestamp DEFAULT now(),
        "paymentStatus" text DEFAULT 'pending',"paymentAmount" numeric DEFAULT 5000,"cashReceivedAt" timestamp);
      CREATE TABLE trip_requests(id uuid PRIMARY KEY,"tripId" varchar,"passengerId" uuid NOT NULL,status text DEFAULT 'driver_selected',"updatedAt" timestamp);`);
      const runner = db.createQueryRunner();
      try {
        await runner.startTransaction();
        await new OngoingTripExpiry1780000155000().up(runner);
        await new TripLifecycleGuards1780000171000().up(runner);
        await runner.commitTransaction();
      } finally {
        await runner.release();
      }
      repository = new TypeOrmOngoingTripExpiryRepository(db);
    });
    afterAll(() => cluster.stop(), 40000);
    beforeEach(() =>
      db.query('TRUNCATE notifications,bookings,trips,trip_requests'),
    );
    async function seed(
      options: {
        age?: number;
        status?: string;
        request?: boolean;
        missingPoint?: boolean;
        empty?: boolean;
      } = {},
    ) {
      const id = randomUUID(),
        driverId = randomUUID(),
        passengerId = randomUUID(),
        bookingId = randomUUID();
      const requestId = options.request ? randomUUID() : null;
      await db.query(
        `INSERT INTO trips(id,"driverId","tripRequestId",status,"departureDate","startedAt","departurePoint","arrivalPoint")
      VALUES($1,$2,$3,$4,$5,$5,ST_GeogFromText('POINT(15.30 -4.30)'),
        CASE WHEN $6 THEN NULL ELSE ST_GeogFromText('POINT(15.31 -4.31)') END)`,
        [
          id,
          driverId,
          requestId,
          options.status ?? 'ongoing',
          // The timestamp columns store UTC wall time, regardless of the test machine's zone.
          new Date(now.getTime() - (options.age ?? ONGOING_EXPIRY_AGE_MS + 1)).toISOString(),
          options.missingPoint ?? false,
        ],
      );
      if (!options.empty)
        await db.query(
          'INSERT INTO bookings(id,"tripId","passengerId") VALUES($1,$2,$3)',
          [bookingId, id, passengerId],
        );
      if (requestId)
        await db.query(
          'INSERT INTO trip_requests(id,"tripId","passengerId") VALUES($1,$2,$3)',
          [requestId, id, passengerId],
        );
      return { id, driverId, passengerId, bookingId, requestId };
    }
    async function state(id: string) {
      const [trip] = await db.query(
        `SELECT t.*, t."ongoingExpiryAnchorAt" AT TIME ZONE 'UTC' AS "anchorInstant"
         FROM trips t WHERE id=$1`,
        [id],
      );
      const [booking] = await db.query(
        'SELECT * FROM bookings WHERE "tripId"=$1',
        [id],
      );
      return { trip, booking };
    }
    it('fences legacy claims and gives existing pauses and resumes a full expiry window', async () => {
      const paused = await seed({ empty: true, status: 'upcoming' });
      const resumed = await seed({ empty: true });
      const future = await seed({ empty: true, status: 'upcoming' });
      const payment = await seed();
      await db.query('UPDATE trips SET "startedAt"=NULL WHERE id=$1', [future.id]);
      await db.query('UPDATE bookings SET "pickedUp"=true WHERE id=$1', [payment.bookingId]);
      const oldClaim = () => db.query(`WITH candidates AS (
        SELECT id FROM trips WHERE status='ongoing' AND "expiredAt" IS NULL
          AND "ongoingExpiryNextCheckAt" <= now() ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED
        ), claimed AS (UPDATE trips t SET "ongoingExpiryNextCheckAt"=now()+interval '10 minutes',
          "ongoingExpiryLease"=$1 FROM candidates c WHERE t.id=c.id RETURNING t.id)
        SELECT * FROM claimed`, [randomUUID()]);
      expect(await oldClaim()).toHaveLength(2);
      const start = (await state(resumed.id)).trip.startedAt;
      const transition = new TripExpiryTransition1780000183000();
      await db.transaction(m => transition.up(m.queryRunner!));
      try {
        const { trip } = await state(resumed.id);
        expect(trip.startedAt).toEqual(start);
        expect(trip.ongoingExpiryLease).toBeNull();
        expect(trip.ongoingExpiryAnchorAt).toBeInstanceOf(Date);
        expect((await state(paused.id)).trip.ongoingExpiryAnchorAt).toEqual(trip.ongoingExpiryAnchorAt);
        expect((await state(future.id)).trip.ongoingExpiryAnchorAt).toBeNull();
        const anchor = trip.anchorInstant.getTime();
        expect(await repository.claim(new Date(anchor + EMPTY_ONGOING_EXPIRY_AGE_MS - 1))).toEqual([]);
        await db.query(`UPDATE trips SET "ongoingExpiryNextCheckAt"=now()-interval '1 minute'`);
        expect(await oldClaim()).toEqual([]);
        const after = new Date(anchor + EMPTY_ONGOING_EXPIRY_AGE_MS + 2);
        const batch = await repository.claim(after);
        expect(batch.map(c => c.id).sort()).toEqual([paused.id, resumed.id].sort());
        // A pre-upgrade API writes only status. Its resume must invalidate the lease.
        await db.query(`UPDATE trips SET status='ongoing' WHERE id=$1`, [paused.id]);
        const changed = (await state(paused.id)).trip;
        expect(changed.anchorInstant.getTime()).toBeGreaterThan(anchor);
        expect(changed.ongoingExpiryLease).toBeNull();
        expect(await repository.expireEmpty(batch.find(c => c.id === paused.id)!, after)).toBe(false);
        expect(await repository.expireEmpty(batch.find(c => c.id === resumed.id)!, after)).toBe(true);
        const later = new Date(anchor + ONGOING_EXPIRY_AGE_MS + 2);
        const held = (await repository.claim(later)).find(c => c.id === payment.id)!;
        expect(await repository.expire(held, 10000, later)).toBe(false);
        expect((await state(payment.id)).booking.status).toBe('accepted');
        expect(await oldClaim()).toEqual([]);
      } finally {
        await db.transaction(m => transition.down(m.queryRunner!));
      }
    });
    it('ages from the last explicit pause or resume while preserving the original start', async () => {
      const resumed = await seed({ empty: true });
      const paused = await seed({ empty: true, status: 'upcoming' });
      const anchor = new Date(now.getTime() - EMPTY_ONGOING_EXPIRY_AGE_MS);
      await db.query('UPDATE trips SET "ongoingExpiryAnchorAt"=$1', [anchor.toISOString()]);
      expect(await repository.claim(now)).toHaveLength(0);
      const before = (await state(paused.id)).trip;
      expect(before).toMatchObject({ status: 'upcoming', expiredAt: null });
      expect(before.startedAt).toBeInstanceOf(Date);
      const later = new Date(now.getTime() + 1);
      const batch = await repository.claim(later);
      expect(batch).toHaveLength(2);
      expect(await repository.expireEmpty(batch.find(c => c.id === paused.id)!, later)).toBe(true);
      expect((await state(paused.id)).trip).toMatchObject({
        status: 'expired',
        expiredAt: later,
        startedAt: before.startedAt,
      });
      const original = (await state(resumed.id)).trip.startedAt;
      await db.query('UPDATE trips SET "ongoingExpiryAnchorAt"=$2 WHERE id=$1', [resumed.id, now.toISOString()]);
      expect(await repository.expireEmpty(batch.find(c => c.id === resumed.id)!, later)).toBe(false);
      expect((await state(resumed.id)).trip.startedAt).toEqual(original);
    });
    it('expires only ongoing rides strictly older than 24 h, leaving exactly 24 h and terminal rides alone', async () => {
      const eligible = await seed();
      await seed({ age: ONGOING_EXPIRY_AGE_MS });
      await seed({ age: ONGOING_EXPIRY_AGE_MS - 1 });
      for (const status of ['upcoming', 'completed', 'cancelled'])
        await seed({ status });
      expect((await repository.claim(now)).map((t) => t.id)).toEqual([
        eligible.id,
      ]);
    });
    it('expires trip, unpaid unboarded booking and its request atomically without dropoff or changing payment fields', async () => {
      const f = await seed({ request: true });
      const [candidate] = await repository.claim(now);
      expect(
        await repository.expire(candidate, 24999, new Date(now.getTime() - 1)),
      ).toBe(false);
      expect(await repository.expire(candidate, 24999, now)).toBe(true);
      const { trip, booking } = await state(f.id);
      expect(trip).toMatchObject({
        status: 'expired',
        completedAt: null,
        expiryRoadDistanceMeters: 24999,
        expirationReason: 'short_ongoing_trip_over_24h',
        expiredAt: now,
      });
      expect(booking).toMatchObject({
        status: 'expired',
        pickedUp: false,
        droppedOff: false,
        droppedOffAt: null,
        droppedOffConfirmedByPassenger: false,
        droppedOffConfirmedAt: null,
        arrivalPrompt: null,
        paymentStatus: 'pending',
        paymentAmount: '5000',
        cashReceivedAt: null,
      });
      expect(
        (
          await db.query('SELECT status FROM trip_requests WHERE id=$1', [
            f.requestId,
          ])
        )[0].status,
      ).toBe('expired');
      const messages = await db.query('SELECT * FROM notifications');
      expect(messages).toHaveLength(2);
      expect(
        messages.every(
          (n) => n.status === 'pending' && n.data.type === 'trip_expired',
        ),
      ).toBe(true);
      expect(await repository.expire(candidate, 24999, now)).toBe(false);
      expect(
        await repository.claim(new Date(now.getTime() + 3600000)),
      ).toHaveLength(0);
    });
    it.each([25000, 29999, 30000, 0, NaN])(
      'repository rejects noneligible road distance %s',
      async (meters) => {
        const f = await seed();
        const [candidate] = await repository.claim(now);
        expect(await repository.expire(candidate, meters, now)).toBe(false);
        expect((await state(f.id)).trip.status).toBe('ongoing');
      },
    );
    it.each([
      `"arrivalPoint"=ST_GeogFromText('POINT(15.5 -4.5)')`,
      `"departurePoint"=ST_GeogFromText('POINT(15.1 -4.1)')`,
      `"departureDate"="departureDate"+interval '1 hour'`,
      `"startedAt"="startedAt"+interval '1 minute'`,
      `status='completed'`,
      `status='cancelled'`,
    ])(
      'does not expire a ride changed during the road lookup (%s)',
      async (change) => {
        const f = await seed();
        const [candidate] = await repository.claim(now);
        await db.query(`UPDATE trips SET ${change} WHERE id=$1`, [f.id]);
        expect(await repository.expire(candidate, 12000, now)).toBe(false);
        expect((await state(f.id)).trip.expiredAt).toBeNull();
        expect(await db.query('SELECT * FROM notifications')).toHaveLength(0);
      },
    );
    it('preserves dropoff and payment already confirmed before the sweep', async () => {
      const f = await seed();
      const [candidate] = await repository.claim(now);
      await db.query(
        `UPDATE bookings SET "droppedOff"=true,"droppedOffAt"=$2,"paymentStatus"='succeeded',
      "cashReceivedAt"=$2 WHERE id=$1`,
        [f.bookingId, now],
      );
      const previous = (await state(f.id)).booking;
      expect(await repository.expire(candidate, 12000, now)).toBe(true);
      expect((await state(f.id)).booking).toEqual(previous);
    });
    it.each([
      `"paymentStatus"='succeeded'`,
      `"paymentStatus"='initiated'`,
      `"paymentStatus"=NULL`,
      `"paymentMode"='electronic'`,
      `"paymentTransactionId"=gen_random_uuid()`,
      `"paymentReference"='test-reference'`,
      `"mixedPaymentAt"=now()`,
      `"mixedTokenAmount"=10`,
      `"cashReceivedAt"=now()`,
      `"pickedUp"=true,"paymentMode"='cash'`,
      `"pickedUp"=true`,
      `"pickedUpAt"=now()`,
      `"pickedUpConfirmedByPassenger"=true`,
      `"pickedUpConfirmedAt"=now()`,
    ])('defers the entire ride without financial/boarding mutation when %s', async change => {
      const f = await seed({ request: true });
      const [candidate] = await repository.claim(now);
      await db.query(`UPDATE bookings SET ${change} WHERE id=$1`, [f.bookingId]);
      const before = (await state(f.id)).booking;
      expect(await repository.expire(candidate, 12000, now)).toBe(false);
      const after = await state(f.id);
      expect(after.booking).toEqual(before);
      expect(after.trip).toMatchObject({ status: 'ongoing', expiredAt: null, ongoingExpiryLease: null });
      expect((await db.query('SELECT status FROM trip_requests WHERE id=$1', [f.requestId]))[0].status)
        .toBe('driver_selected');
      expect(await repository.claim(now)).toHaveLength(0);
      const later = new Date(now.getTime() + 3600001);
      const [retry] = await repository.claim(later);
      expect(await repository.expire(retry, 12000, later)).toBe(false);
      const notifications = await db.query('SELECT * FROM notifications');
      expect(notifications).toHaveLength(2);
      expect(notifications.every(n => n.data.type === 'trip_expiry_review_required')).toBe(true);
    });
    it('rechecks a payment committed concurrently before touching any other booking', async () => {
      const f = await seed();
      const other = randomUUID();
      await db.query('INSERT INTO bookings(id,"tripId","passengerId") VALUES($1,$2,$3)', [other, f.id, randomUUID()]);
      const [candidate] = await repository.claim(now);
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      let expiry: Promise<boolean> | undefined;
      try {
        await runner.query(`UPDATE bookings SET "paymentStatus"='initiated' WHERE id=$1`, [f.bookingId]);
        expiry = repository.expire(candidate, 12000, now);
        // Commit while the expiry worker is contending for the booking lock.
        await runner.commitTransaction();
        expect(await expiry).toBe(false);
        expect((await state(f.id)).trip.status).toBe('ongoing');
        expect((await db.query('SELECT status FROM bookings WHERE id=$1', [other]))[0].status).toBe('accepted');
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await expiry?.catch(() => {});
        await runner.release();
      }
    });
    it('claims empty rides strictly after 5 h regardless of road distance or coordinates', async () => {
      const f = await seed({
        age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
        empty: true,
        missingPoint: true,
      });
      await seed({ age: EMPTY_ONGOING_EXPIRY_AGE_MS, empty: true });
      await seed({ age: EMPTY_ONGOING_EXPIRY_AGE_MS - 1, empty: true });
      for (const status of ['upcoming', 'completed', 'cancelled'])
        await seed({
          age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
          empty: true,
          status,
        });
      const candidates = await repository.claim(now);
      expect(candidates).toHaveLength(1);
      expect(candidates[0]).toMatchObject({ id: f.id, rule: 'empty' });
      expect(
        await repository.expireEmpty(
          candidates[0],
          new Date(now.getTime() - 1),
        ),
      ).toBe(false);
      expect(await repository.expireEmpty(candidates[0], now)).toBe(true);
      expect((await state(f.id)).trip).toMatchObject({
        status: 'expired',
        expiredAt: now,
        completedAt: null,
        expiryRoadDistanceMeters: null,
        expirationReason: 'empty_ongoing_trip_over_5h',
      });
      const notifications = await db.query('SELECT * FROM notifications');
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        userId: f.driverId,
        status: 'pending',
        data: { type: 'trip_expired', reason: 'empty_ongoing_trip_over_5h' },
      });
      expect(await repository.expireEmpty(candidates[0], now)).toBe(false);
    });
    it.each(['pending', 'accepted', 'boarding_uncertain'])(
      'protects a %s booking before boarding from the 5 h rule',
      async (status) => {
        const f = await seed({ age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1 });
        await db.query(
          'UPDATE bookings SET status=$2,"pickedUp"=false WHERE id=$1',
          [f.bookingId, status],
        );
        expect(await repository.claim(now)).toHaveLength(0);
      },
    );
    it('protects an onboard passenger from the 5 h rule', async () => {
      await seed({ age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1 });
      expect(await repository.claim(now)).toHaveLength(0);
    });
    it('fails closed on a missing linked request, but allows a cancelled request without passengers', async () => {
      const f = await seed({
        age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
        empty: true,
        request: true,
      });
      await db.query('DELETE FROM trip_requests WHERE id=$1', [f.requestId]);
      expect(await repository.claim(now)).toHaveLength(0);
      // Legacy varchar references must not make the entire batch fail its UUID cast.
      await db.query('UPDATE trips SET "tripRequestId"=$2 WHERE id=$1', [
        f.id,
        'legacy-invalid',
      ]);
      expect(await repository.claim(now)).toHaveLength(0);
      await db.query('UPDATE trips SET "tripRequestId"=$2 WHERE id=$1', [
        f.id,
        f.requestId,
      ]);
      await db.query(
        'INSERT INTO trip_requests(id,"tripId","passengerId",status) VALUES($1,$2,$3,$4)',
        [f.requestId, f.id, f.passengerId, 'cancelled'],
      );
      const [candidate] = await repository.claim(now);
      expect(await repository.expireEmpty(candidate, now)).toBe(true);
      expect(
        (await db.query('SELECT "userId" FROM notifications')).map(
          (n) => n.userId,
        ),
      ).toEqual([f.driverId]);
    });
    it.each(['rejected', 'cancelled', 'expired', 'no_show', 'completed'])(
      'does not count a historical %s booking as an active passenger',
      async (status) => {
        const f = await seed({ age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1 });
        await db.query(
          'UPDATE bookings SET status=$2,"pickedUp"=false WHERE id=$1',
          [f.bookingId, status],
        );
        const previous = (await state(f.id)).booking;
        const [candidate] = await repository.claim(now);
        expect(await repository.expireEmpty(candidate, now)).toBe(true);
        expect((await state(f.id)).booking).toEqual(previous);
        expect(await db.query('SELECT * FROM notifications')).toHaveLength(1);
      },
    );
    it.each(['pending', 'offers_received', 'driver_selected'])(
      'protects a linked %s request even without its booking',
      async (status) => {
        const f = await seed({
          age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
          empty: true,
          request: true,
        });
        await db.query('UPDATE trip_requests SET status=$2 WHERE id=$1', [
          f.requestId,
          status,
        ]);
        expect(await repository.claim(now)).toHaveLength(0);
      },
    );
    it('notifies the request passenger at 24 h even if their booking is missing', async () => {
      const f = await seed({ empty: true, request: true });
      const [candidate] = await repository.claim(now);
      expect(candidate.rule).toBe('short');
      expect(await repository.expireEmpty(candidate, now)).toBe(false);
      expect(await repository.expire(candidate, 12000, now)).toBe(true);
      expect(
        (await db.query('SELECT "userId" FROM notifications'))
          .map((n) => n.userId)
          .sort(),
      ).toEqual([f.driverId, f.passengerId].sort());
    });
    it('uses the actual start, not an old planned departure, with fallback for legacy rides', async () => {
      const recent = await seed({ empty: true });
      await db.query('UPDATE trips SET "startedAt"=$2 WHERE id=$1', [
        recent.id,
        now.toISOString(),
      ]);
      const legacy = await seed({
        age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
        empty: true,
      });
      await db.query('UPDATE trips SET "startedAt"=NULL WHERE id=$1', [
        legacy.id,
      ]);
      const [candidate] = await repository.claim(now);
      expect(candidate.id).toBe(legacy.id);
      expect(await repository.expireEmpty(candidate, now)).toBe(true);
      expect((await state(recent.id)).trip.status).toBe('ongoing');
    });
    it('does not apply the 24 h rule to an empty candidate that just gained a passenger', async () => {
      const f = await seed({
        empty: true,
        age: EMPTY_ONGOING_EXPIRY_AGE_MS + 1,
      });
      const [candidate] = await repository.claim(now);
      await db.query(
        'INSERT INTO bookings(id,"tripId","passengerId") VALUES($1,$2,$3)',
        [f.bookingId, f.id, f.passengerId],
      );
      expect(await repository.expireEmpty(candidate, now)).toBe(false);
      expect(await repository.expire(candidate, 12000, now)).toBe(false);
      expect((await state(f.id)).trip.status).toBe('ongoing');
      expect(await db.query('SELECT * FROM notifications')).toHaveLength(0);
    });
    it('rechecks passenger presence after a concurrent booking commits under the admission gate', async () => {
      const f = await seed({ empty: true });
      const [candidate] = await repository.claim(now);
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      let expiry: Promise<boolean> | undefined;
      try {
        await lockTripBookingCreation(runner.manager, f.id);
        await runner.query(
          'INSERT INTO bookings(id,"tripId","passengerId") VALUES($1,$2,$3)',
          [f.bookingId, f.id, f.passengerId],
        );
        expiry = repository.expireEmpty(candidate, now);
        // Observe real contention, not just two promises that happen to run serially.
        let waiting = false;
        const deadline = Date.now() + 800;
        while (!waiting && Date.now() < deadline) {
          [{ waiting }] = await db.query(`SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
          ) AS waiting`);
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiting).toBe(true);
        await runner.commitTransaction();
        expect(await expiry).toBe(false);
        expect((await state(f.id)).trip.status).toBe('ongoing');
        expect(await db.query('SELECT * FROM notifications')).toHaveLength(0);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await expiry?.catch(() => {});
        await runner.release();
      }
    });
    it('has one winner and one notification when empty and short expiry compete', async () => {
      const f = await seed({ empty: true });
      const [candidate] = await repository.claim(now);
      const outcomes = await Promise.all([
        repository.expireEmpty(candidate, now),
        repository.expire(candidate, 12000, now),
      ]);
      expect(outcomes.sort()).toEqual([false, true]);
      expect((await state(f.id)).trip.status).toBe('expired');
      expect(await db.query('SELECT * FROM notifications')).toHaveLength(1);
    });
    it('fences stale GPS saves from reopening/finishing the expired trip or validating a dropoff', async () => {
      const f = await seed();
      const [candidate] = await repository.claim(now);
      await repository.expire(candidate, 12000, now);
      await expect(
        db.query(
          `UPDATE trips SET status='completed',"completedAt"=$2 WHERE id=$1`,
          [f.id, now],
        ),
      ).rejects.toThrow('cannot be reopened');
      await expect(
        db.query(
          `UPDATE bookings SET status='accepted',"droppedOff"=true WHERE id=$1`,
          [f.bookingId],
        ),
      ).rejects.toThrow('cannot be reopened');
      // A verified callback for a previously initiated payment is not falsified or blocked by this job.
      await db.query(
        `UPDATE bookings SET "paymentStatus"='succeeded' WHERE id=$1`,
        [f.bookingId],
      );
    });
    it('has one winner across concurrent workers, no duplicate notifications', async () => {
      await seed();
      const [candidate] = await repository.claim(now);
      expect(
        (
          await Promise.all([
            repository.expire(candidate, 12000, now),
            repository.expire(candidate, 12000, now),
          ])
        ).sort(),
      ).toEqual([false, true]);
      expect(await db.query('SELECT * FROM notifications')).toHaveLength(2);
    });
    it('bounds claims, partitions concurrent workers and rejects an expired lease', async () => {
      for (let n = 0; n < 23; n++) await seed();
      const [first, second] = await Promise.all([
        repository.claim(now),
        repository.claim(now),
      ]);
      expect(first.length).toBeLessThanOrEqual(20);
      expect(second.length).toBeLessThanOrEqual(20);
      expect(new Set([...first, ...second].map((t) => t.id)).size).toBe(23);
      const later = new Date(now.getTime() + 11 * 60000);
      const renewed = await repository.claim(later);
      const old = [...first, ...second].find((t) =>
        renewed.some((n) => n.id === t.id),
      )!;
      expect(await repository.expire(old, 12000, later)).toBe(false);
      await repository.defer(old, later);
      expect((await state(old.id)).trip.ongoingExpiryLease).not.toBeNull();
    });
    it('retries deferred long/unknown routes hourly without starving other rides', async () => {
      await seed();
      const [candidate] = await repository.claim(now);
      await repository.defer(candidate, now);
      expect(
        await repository.claim(new Date(now.getTime() + 30 * 60000)),
      ).toHaveLength(0);
      expect(
        await repository.claim(new Date(now.getTime() + 60 * 60000)),
      ).toHaveLength(1);
    });
    it.each([false, true])(
      'rolls the expiration back if the notification outbox write fails (empty=%s)',
      async (empty) => {
        const f = await seed({ empty });
        const [candidate] = await repository.claim(now);
        await db.query(
          `ALTER TABLE notifications ADD CONSTRAINT fail_expiry_test CHECK(title <> 'Trajet expiré')`,
        );
        try {
          await expect(
            empty
              ? repository.expireEmpty(candidate, now)
              : repository.expire(candidate, 12000, now),
          ).rejects.toThrow('fail_expiry_test');
          expect((await state(f.id)).trip.status).toBe('ongoing');
          if (!empty)
            expect((await state(f.id)).booking.status).toBe('accepted');
        } finally {
          await db.query(
            'ALTER TABLE notifications DROP CONSTRAINT fail_expiry_test',
          );
        }
      },
    );
  },
);
