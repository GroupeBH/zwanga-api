import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { DriverApproachDispatch1780000153000 } from '../../database/migrations/1780000153000-DriverApproachDispatch';
import { claimApproachSearch } from './approach-dispatch';
import { driverApproachSchemaSql } from '../../health/health.controller';
import { DriverDispatchService } from './dispatch.service';

describe('approach search wiring', () => {
  const build = (query: jest.Mock, sequential: { driverAvailable: jest.Mock } | undefined) => {
    const service = Object.create(DriverDispatchService.prototype) as DriverDispatchService;
    Object.assign(service, { db: { query }, sequential, logger: { warn: jest.fn() }, approachWarnedUntil: 0 });
    return service as unknown as { approached(id: string): Promise<boolean>; logger: { warn: jest.Mock } };
  };
  it('never fails a position update when the check itself fails', async () => {
    const service = build(jest.fn().mockRejectedValue(new Error('column "approachCheckedAt" does not exist')), { driverAvailable: jest.fn() });
    await expect(service.approached('driver')).resolves.toBe(false);
    await expect(service.approached('driver')).resolves.toBe(false);
    expect(service.logger.warn).toHaveBeenCalledTimes(1);
  });
  it('does not query when sequential dispatch is absent', async () => {
    const query = jest.fn();
    await expect(build(query, undefined).approached('driver')).resolves.toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
  it('reports a due search', async () => {
    await expect(build(jest.fn().mockResolvedValue([{ anchored: true }]), { driverAvailable: jest.fn() }).approached('driver')).resolves.toBe(true);
  });
});

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('approach search on disposable PostgreSQL/PostGIS', () => {
  const cluster = new IsolatedPostgres(bin!);
  const migration = new DriverApproachDispatch1780000153000();
  let db: DataSource;
  const driver = randomUUID();
  // ~0.009 degree of latitude is 1 km.
  const moveTo = (latitude: number, values = '"updatedAt" = now()') => db.query(
    `UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(15.3, $2), 4326)::geography, ${values} WHERE "driverId" = $1`,
    [driver, latitude]);
  const rewind = () => db.query(`UPDATE driver_dispatch_presence SET "approachCheckedAt" = now() - interval '2 minutes'`);
  beforeAll(async () => {
    db = await cluster.start();
    await db.query(`CREATE EXTENSION postgis;
      CREATE TABLE driver_dispatch_presence ("driverId" uuid PRIMARY KEY, position geography(Point,4326) NOT NULL,
        "expiresAt" timestamptz NOT NULL, "updatedAt" timestamptz NOT NULL DEFAULT now(), "discoveryEnabled" boolean)`);
    const runner = db.createQueryRunner();
    await migration.up(runner);
    await migration.up(runner);
    await runner.release();
  }, 90000);
  afterAll(async () => { await cluster.stop(); }, 45000);
  beforeEach(async () => {
    await db.query('TRUNCATE driver_dispatch_presence');
    await db.query(`INSERT INTO driver_dispatch_presence ("driverId", position, "expiresAt", "discoveryEnabled")
      VALUES ($1, ST_SetSRID(ST_MakePoint(15.3, -4.32), 4326)::geography, now() + interval '1 hour', true)`, [driver]);
  });

  it('only anchors the first position, then searches after a real move', async () => {
    expect(await claimApproachSearch(db, driver)).toBe(false);
    await rewind();
    await moveTo(-4.325);
    expect(await claimApproachSearch(db, driver)).toBe(false);
    await moveTo(-4.3295);
    expect(await claimApproachSearch(db, driver)).toBe(true);
    // The anchor moved with the search: staying there triggers nothing more.
    await rewind();
    expect(await claimApproachSearch(db, driver)).toBe(false);
  });
  it('searches at most once per minute', async () => {
    await claimApproachSearch(db, driver);
    await moveTo(-4.34);
    expect(await claimApproachSearch(db, driver)).toBe(false);
    await rewind();
    expect(await claimApproachSearch(db, driver)).toBe(true);
    await moveTo(-4.36);
    expect(await claimApproachSearch(db, driver)).toBe(false);
  });
  it('ignores offline drivers and old positions', async () => {
    await claimApproachSearch(db, driver);
    await rewind();
    await moveTo(-4.34, `"updatedAt" = now() - interval '10 minutes'`);
    expect(await claimApproachSearch(db, driver)).toBe(false);
    await moveTo(-4.34, `"updatedAt" = now(), "discoveryEnabled" = false`);
    expect(await claimApproachSearch(db, driver)).toBe(false);
    await moveTo(-4.34, `"discoveryEnabled" = true`);
    expect(await claimApproachSearch(db, driver)).toBe(true);
    expect(await claimApproachSearch(db, randomUUID())).toBe(false);
  });
  it('detects an incomplete approach migration and its repair in readiness', async () => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      const check = async () => (await runner.query(`SELECT ${driverApproachSchemaSql} AS ready`))[0].ready;
      expect(await check()).toBe(true);
      await runner.query('ALTER TABLE driver_dispatch_presence DROP COLUMN "approachCheckedAt"');
      expect(await check()).toBe(false);
      await migration.up(runner);
      expect(await check()).toBe(true);
      await migration.down(runner);
      expect(await check()).toBe(false);
    } finally { await runner.rollbackTransaction(); await runner.release(); }
  });

  it('rolls back without touching positions', async () => {
    const runner = db.createQueryRunner();
    await migration.down(runner);
    await runner.release();
    await expect(claimApproachSearch(db, driver)).rejects.toThrow('approachCheckedPosition');
    expect(await db.query('SELECT count(*)::int AS n FROM driver_dispatch_presence')).toEqual([{ n: 1 }]);
  });
});
