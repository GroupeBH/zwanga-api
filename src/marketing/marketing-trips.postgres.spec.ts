import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { PDFDocument } from 'pdf-lib';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { tripsReport } from './marketing-trips.report';
import { MarketingAnalytics } from './marketing.analytics';
import { MarketingDateIndexes1780000174000 } from '../database/migrations/1780000174000-MarketingDateIndexes';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'marketing trip statistics on disposable PostgreSQL',
  () => {
    jest.setTimeout(120000);
    const cluster = new IsolatedPostgres(bin!);
    const driver = randomUUID(),
      passenger = randomUUID(),
      removed = randomUUID(),
      staff = randomUUID();
    let db: DataSource, analytics: MarketingAnalytics;

    beforeAll(async () => {
      db = await cluster.start();
      await db.query(`
        CREATE TABLE users(id uuid PRIMARY KEY,role text NOT NULL,"firstName" text DEFAULT 'Private',
          phone text DEFAULT '+243900000009',"deletedAt" timestamptz,"createdAt" timestamp DEFAULT now());
        CREATE TABLE trips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"driverId" uuid,status text,
          "createdAt" timestamp,"startedAt" timestamp,"completedAt" timestamp,"departureDate" timestamp,
          "availableSeats" int DEFAULT 0,"licensePlate" text DEFAULT 'KN-0001');
        CREATE TABLE trip_requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"passengerId" uuid,status text,
          "createdAt" timestamp,"departureDateMax" timestamp,"deletedAt" timestamptz);
        CREATE TABLE bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"passengerId" uuid,"tripId" uuid,
          status text,"numberOfSeats" int,"createdAt" timestamp);`);
      await db.query(
        `INSERT INTO users(id,role,"deletedAt") VALUES ($1,'driver',NULL),($2,'passenger',NULL),
          ($3,'driver',now()),($4,'admin',NULL)`,
        [driver, passenger, removed, staff],
      );
      // Kinshasa = UTC+1 : le 10 mars commence le 9 mars à 23 h UTC.
      const [first] = await db.query<{ id: string }[]>(
        `INSERT INTO trips("driverId",status,"createdAt","startedAt","completedAt") VALUES
          ($1,'completed','2025-03-09 23:30','2025-03-10 08:00','2025-03-10 09:00') RETURNING id`,
        [driver],
      );
      await db.query(
        `INSERT INTO trips("driverId",status,"createdAt","completedAt") VALUES
          ($1,'cancelled','2025-03-10 10:00',NULL),
          ($1,'expired','2025-03-11 12:00',NULL),
          ($1,'completed','2025-03-09 22:30','2025-03-10 07:00'),
          ($2,'completed','2025-03-10 10:00','2025-03-10 11:00')`,
        [driver, removed],
      );
      await db.query(
        `INSERT INTO trips("driverId",status,"createdAt","departureDate","availableSeats") VALUES
          ($1,'ongoing',now() AT TIME ZONE 'UTC',now() AT TIME ZONE 'UTC',0),
          ($1,'upcoming',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')+interval '1 hour',3),
          ($1,'upcoming',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')+interval '5 hours',2),
          ($1,'upcoming',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')-interval '1 hour',4),
          ($2,'upcoming',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')+interval '1 hour',4)`,
        [driver, removed],
      );
      await db.query(
        `INSERT INTO trip_requests("passengerId",status,"createdAt","departureDateMax","deletedAt") VALUES
          ($1,'pending','2025-03-10 11:00','2025-03-10 13:00',NULL),
          ($1,'pending','2025-03-10 11:30','2025-03-10 13:00',now()),
          ($1,'pending',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')+interval '3 hours',NULL),
          ($1,'offers_received',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')-interval '1 hour',NULL),
          ($1,'driver_selected',now() AT TIME ZONE 'UTC',(now() AT TIME ZONE 'UTC')+interval '3 hours',NULL)`,
        [passenger],
      );
      await db.query(
        `INSERT INTO bookings("passengerId","tripId",status,"numberOfSeats","createdAt") VALUES
          ($1,$2,'completed',2,'2025-03-10 05:00'),($1,$2,'cancelled',1,'2025-03-10 06:00')`,
        [passenger, first.id],
      );
      analytics = new MarketingAnalytics(db);
    });
    afterAll(async () => cluster.stop());

    it('installs the three date indexes online, reruns safely and restores timeouts', async () => {
      const runner = db.createQueryRunner();
      const migration = new MarketingDateIndexes1780000174000();
      const options = () => runner.query("SELECT current_setting('statement_timeout'), current_setting('lock_timeout') AS locks");
      const indexes = () => runner.query("SELECT indexname FROM pg_indexes WHERE indexname LIKE 'IDX_marketing_%'");
      try {
        const prior = await options();
        await migration.up(runner);
        await migration.up(runner);
        expect(await indexes()).toHaveLength(3);
        await migration.down(runner);
        expect(await indexes()).toHaveLength(0);
        expect(await options()).toEqual(prior);
      } finally {
        await runner.release();
      }
    });

    it('coalesces equal aggregate reads and expires them without mixing intervals', async () => {
      const dashboard = new MarketingAnalytics(db);
      const read = jest.spyOn(db, 'transaction');
      const time = jest.spyOn(Date, 'now').mockReturnValue(Date.now());
      const range = { from: '2025-03-10', to: '2025-03-11' };
      try {
        await Promise.all([dashboard.trips(range), dashboard.trips(range)]);
        await dashboard.trips(range);
        expect(read).toHaveBeenCalledTimes(1);
        await dashboard.trips({ ...range, interval: 'day' });
        expect(read).toHaveBeenCalledTimes(2);
        time.mockReturnValue(Date.now() + 16_000);
        await dashboard.trips(range);
        expect(read).toHaveBeenCalledTimes(3);
      } finally {
        time.mockRestore();
        read.mockRestore();
      }
    });

    it('counts a past window in Kinshasa time, without deleted or staff accounts', async () => {
      const data = await analytics.trips({
        from: '2025-03-10',
        to: '2025-03-11',
      });
      expect(data.interval).toBe('hour');
      expect(data.current).toMatchObject({
        published: 3,
        started: 1,
        completed: 2,
        requests: 1,
        bookings: 2,
        bookedSeats: 2,
        statuses: {
          upcoming: 0,
          ongoing: 0,
          completed: 1,
          cancelled: 1,
          expired: 1,
        },
        completionPercent: 33.33,
        cancellationPercent: 33.33,
      });
      expect(data.previous.published).toBe(1);
      expect(data.series).toHaveLength(48);
      expect(data.series[0]).toMatchObject({
        from: '2025-03-10T00:00',
        published: 1,
      });
      expect(data.series.reduce((n, s) => n + s.published, 0)).toBe(3);
      expect(data.series.reduce((n, s) => n + s.completed, 0)).toBe(2);
      expect(JSON.stringify(data)).not.toMatch(
        new RegExp(`${driver}|${passenger}|Private|KN-0001|243900`),
      );
    });

    it('takes a live snapshot that ignores stale departures and closed requests', async () => {
      const data = await analytics.trips({});
      expect(data.live).toEqual({
        ongoing: 1,
        departingSoon: 1,
        upcoming: 2,
        availableSeats: 5,
        openRequests: 1,
      });
      expect(data.interval).toBe('day');
      expect(data.series.length).toBeLessThanOrEqual(30);
      const today = await analytics.trips({
        from: data.window.to,
        to: data.window.to,
      });
      expect(today.series.length).toBeGreaterThanOrEqual(1);
      expect(today.series.length).toBeLessThanOrEqual(24);
    });

    it('exports the same aggregates as a spreadsheet and a paged PDF', async () => {
      const data = await analytics.trips({
        from: '2025-03-10',
        to: '2025-03-11',
      });
      const xls = await tripsReport(data, 'xls');
      expect(xls.filename).toBe('zwanga-trajets-2025-03-10-2025-03-11.xls');
      expect(xls.buffer.toString()).toContain('2025-03-10 00:00');
      expect(xls.buffer.toString()).not.toContain(driver);
      const pdf = await tripsReport(data, 'pdf');
      expect((await PDFDocument.load(pdf.buffer)).getPageCount()).toBe(2);
    });
  },
);
