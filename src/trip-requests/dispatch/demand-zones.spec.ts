import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { demandZoneLevel, driverDemandZones, toDemandZone } from './demand-zones';

describe('demand zone policy', () => {
  it('ranks demand that nearby drivers do not already cover', () => {
    expect(demandZoneLevel(5, 2, 1)).toBe('high');
    expect(demandZoneLevel(5, 2, 5)).toBe('medium');
    expect(demandZoneLevel(2, 1, 0)).toBe('medium');
    expect(demandZoneLevel(2, 1, 3)).toBe('low');
    expect(demandZoneLevel(0, 1, 0)).toBe('low');
  });
  it('tells the driver how far to move to receive the orders', () => {
    const row = { latitude: '-4.32004', longitude: 15.3, recentRequests: '4', waitingRequests: 2, nearbyDrivers: 0 };
    expect(toDemandZone({ ...row, distanceMeters: 7400.6 })).toMatchObject({
      id: '-4.32:15.3', level: 'high', distanceMeters: 7401, withinReceptionRadius: false, approachMeters: 2401,
    });
    expect(toDemandZone({ ...row, distanceMeters: 1200 })).toMatchObject({ withinReceptionRadius: true, approachMeters: 0 });
  });
});

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('demand zones on disposable PostgreSQL/PostGIS', () => {
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  const driver = randomUUID(), motoDriver = randomUUID(), otherDriver = randomUUID();
  const point = (lng: number, lat: number) => `SRID=4326;POINT(${lng} ${lat})`;
  // Gombe is ~8 km from the driver; Limete ~1 km.
  const here = point(15.35, -4.38), gombe = [15.3, -4.32] as const, limete = [15.345, -4.372] as const;
  const request = (at: readonly [number, number], values: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: randomUUID(), passengerId: randomUUID(), status: 'pending', departurePoint: point(at[0], at[1]),
      vehicleType: 'car', departureDateMin: new Date(), departureDateMax: new Date(Date.now() + 1800_000), ...values,
    };
    const keys = Object.keys(row);
    return db.query(`INSERT INTO trip_requests (${keys.map(key => `"${key}"`).join(',')})
      VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`, keys.map(key => row[key]));
  };
  const presence = (id: string, position: string) => db.query(`INSERT INTO driver_dispatch_presence
    ("driverId", position, "expiresAt", "updatedAt", "discoveryEnabled") VALUES ($1, $2, now() + interval '1 hour', now(), true)`, [id, position]);
  beforeAll(async () => {
    db = await cluster.start();
    await db.query(`CREATE EXTENSION postgis;
      CREATE TABLE vehicles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ownerId" varchar, "isActive" boolean, type varchar);
      CREATE TABLE driver_dispatch_presence ("driverId" uuid PRIMARY KEY, position geography(Point,4326),
        "expiresAt" timestamptz, "updatedAt" timestamptz, "discoveryEnabled" boolean);
      CREATE TABLE trips (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "driverId" uuid, status varchar,
        "destinationReachedAt" timestamptz, "currentLocation" geography(Point,4326), "lastLocationUpdateAt" timestamptz);
      CREATE TABLE trip_requests (id uuid PRIMARY KEY, "passengerId" varchar, status varchar,
        "departurePoint" geography(Point,4326), "vehicleType" varchar, "vehicleTypes" text[], "selectedDriverId" uuid,
        "tripId" uuid, "targetDriverId" uuid, "departureDateMin" timestamptz, "departureDateMax" timestamptz,
        "createdAt" timestamptz NOT NULL DEFAULT now())`);
    await db.query(`INSERT INTO vehicles ("ownerId", "isActive", type) VALUES ($1, true, 'car'), ($2, true, 'motorcycle_2_wheels')`, [driver, motoDriver]);
  }, 90000);
  afterAll(async () => { await cluster.stop(); }, 45000);
  beforeEach(async () => {
    await db.query('TRUNCATE trip_requests, driver_dispatch_presence');
    await presence(driver, here);
  });

  it('groups current orders by zone and ranks the busiest first', async () => {
    for (let index = 0; index < 4; index++) await request(gombe);
    await request(gombe, { status: 'driver_selected', selectedDriverId: otherDriver });
    await request(limete);
    const result = await driverDemandZones(db.manager, driver);
    expect(result).toMatchObject({ receptionRadiusMeters: 5000, receivingOrders: true });
    expect(result.zones).toHaveLength(2);
    expect(result.zones[0]).toMatchObject({ latitude: -4.32, longitude: 15.3, recentRequests: 5, waitingRequests: 4,
      level: 'high', withinReceptionRadius: false });
    expect(result.zones[0].distanceMeters).toBeGreaterThan(7000);
    expect(result.zones[0].approachMeters).toBe(result.zones[0].distanceMeters - 5000);
    expect(result.zones[1]).toMatchObject({ recentRequests: 1, waitingRequests: 1, level: 'low', withinReceptionRadius: true, approachMeters: 0 });
  });
  it('ignores orders the driver cannot receive', async () => {
    await request(gombe, { vehicleType: 'motorcycle_2_wheels' });
    await request(gombe, { targetDriverId: otherDriver });
    await request(gombe, { passengerId: driver });
    await request(gombe, { departureDateMin: new Date(Date.now() + 86400_000), departureDateMax: new Date(Date.now() + 90000_000) });
    await request(gombe, { status: 'cancelled', createdAt: new Date(Date.now() - 7200_000), departureDateMax: new Date(Date.now() - 3700_000) });
    await request([15.9, -4.9]);
    expect((await driverDemandZones(db.manager, driver)).zones).toEqual([]);
    await presence(motoDriver, here);
    expect((await driverDemandZones(db.manager, motoDriver)).zones).toMatchObject([{ waitingRequests: 1 }]);
  });
  it('counts one passenger once and needs two recent orders when none is waiting', async () => {
    const passengerId = randomUUID();
    await request(gombe, { passengerId, status: 'cancelled' });
    await request(gombe, { passengerId, status: 'cancelled' });
    expect((await driverDemandZones(db.manager, driver)).zones).toEqual([]);
    await request(gombe, { status: 'expired' });
    expect((await driverDemandZones(db.manager, driver)).zones).toMatchObject([{ recentRequests: 2, waitingRequests: 0 }]);
  });
  it('lowers the level when other drivers already wait in the zone', async () => {
    for (let index = 0; index < 3; index++) await request(gombe);
    expect((await driverDemandZones(db.manager, driver)).zones[0]).toMatchObject({ level: 'high', nearbyDrivers: 0 });
    for (let index = 0; index < 4; index++) await presence(randomUUID(), point(gombe[0], gombe[1]));
    expect((await driverDemandZones(db.manager, driver)).zones[0]).toMatchObject({ level: 'medium', nearbyDrivers: 4 });
  });
  it('uses the map position when given and requires a position otherwise', async () => {
    for (let index = 0; index < 2; index++) await request(gombe);
    const near = await driverDemandZones(db.manager, driver, { latitude: gombe[1], longitude: gombe[0] });
    expect(near.zones[0]).toMatchObject({ withinReceptionRadius: true });
    await db.query('TRUNCATE driver_dispatch_presence');
    await expect(driverDemandZones(db.manager, driver)).rejects.toMatchObject({ response: { code: 'DRIVER_POSITION_REQUIRED' } });
    await db.query(`INSERT INTO driver_dispatch_presence ("driverId", position, "expiresAt", "updatedAt", "discoveryEnabled")
      VALUES ($1, $2, now(), now(), false)`, [driver, here]);
    expect(await driverDemandZones(db.manager, driver, { latitude: -4.38, longitude: 15.35 })).toMatchObject({ receivingOrders: false });
  });
});
