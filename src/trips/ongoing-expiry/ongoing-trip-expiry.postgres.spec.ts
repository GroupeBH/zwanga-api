import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { Notification } from '../../notifications/entities/notification.entity';
import { OngoingTripExpiry1780000155000 } from '../../database/migrations/1780000155000-OngoingTripExpiry';
import { TypeOrmOngoingTripExpiryRepository } from './typeorm-ongoing-trip-expiry.repository';
import { ONGOING_EXPIRY_AGE_MS } from './ongoing-trip-expiry.policy';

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
        status text DEFAULT 'accepted',"pickedUp" boolean DEFAULT true,
        "droppedOff" boolean DEFAULT false,"droppedOffAt" timestamp,
        "droppedOffConfirmedByPassenger" boolean DEFAULT false,"droppedOffConfirmedAt" timestamp,
        "arrivalPrompt" jsonb DEFAULT '{"state":"pending"}',"updatedAt" timestamp DEFAULT now(),
        "paymentStatus" text DEFAULT 'pending',"paymentAmount" numeric DEFAULT 5000,"cashReceivedAt" timestamp);
      CREATE TABLE trip_requests(id uuid PRIMARY KEY,"tripId" varchar,status text DEFAULT 'driver_selected',"updatedAt" timestamp);`);
      const runner = db.createQueryRunner();
      try {
        await runner.startTransaction();
        await new OngoingTripExpiry1780000155000().up(runner);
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
          new Date(now.getTime() - (options.age ?? ONGOING_EXPIRY_AGE_MS + 1)),
          options.missingPoint ?? false,
        ],
      );
      await db.query(
        'INSERT INTO bookings(id,"tripId","passengerId") VALUES($1,$2,$3)',
        [bookingId, id, passengerId],
      );
      if (requestId)
        await db.query('INSERT INTO trip_requests(id,"tripId") VALUES($1,$2)', [
          requestId,
          id,
        ]);
      return { id, driverId, passengerId, bookingId, requestId };
    }
    async function state(id: string) {
      const [trip] = await db.query('SELECT * FROM trips WHERE id=$1', [id]);
      const [booking] = await db.query(
        'SELECT * FROM bookings WHERE "tripId"=$1',
        [id],
      );
      return { trip, booking };
    }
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
    it('expires trip, unresolved booking and its request atomically without dropoff or financial writes', async () => {
      const f = await seed({ request: true });
      const [candidate] = await repository.claim(now);
      expect(await repository.expire(candidate, 29999, now)).toBe(true);
      const { trip, booking } = await state(f.id);
      expect(trip).toMatchObject({
        status: 'expired',
        completedAt: null,
        expiryRoadDistanceMeters: 29999,
        expirationReason: 'short_ongoing_trip_over_24h',
        expiredAt: now,
      });
      expect(booking).toMatchObject({
        status: 'expired',
        pickedUp: true,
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
      expect(await repository.expire(candidate, 29999, now)).toBe(false);
      expect(
        await repository.claim(new Date(now.getTime() + 3600000)),
      ).toHaveLength(0);
    });
    it.each([30000, 30001, 0, NaN])(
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
    it('rolls the expiration back if the notification outbox write fails', async () => {
      const f = await seed();
      const [candidate] = await repository.claim(now);
      await db.query(
        `ALTER TABLE notifications ADD CONSTRAINT fail_expiry_test CHECK(title <> 'Trajet expiré')`,
      );
      try {
        await expect(repository.expire(candidate, 12000, now)).rejects.toThrow(
          'fail_expiry_test',
        );
        expect((await state(f.id)).trip.status).toBe('ongoing');
        expect((await state(f.id)).booking.status).toBe('accepted');
      } finally {
        await db.query(
          'ALTER TABLE notifications DROP CONSTRAINT fail_expiry_test',
        );
      }
    });
  },
);
