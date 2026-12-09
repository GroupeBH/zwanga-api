import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import {
  BadRequestException,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AdminTripMapService, mapCoordinate } from './admin-trip-map.service';
import { AdminTripMapController } from './admin-trip-map.controller';

describe('map coordinates', () => {
  it('reads GeoJSON longitude first and rejects invalid coordinates without inventing a location', () => {
    expect(mapCoordinate({ coordinates: [15.3, -4.3] })).toEqual({
      lat: -4.3,
      lng: 15.3,
    });
    for (const point of [
      null,
      { coordinates: [0, 0] },
      { coordinates: [181, 1] },
      { coordinates: [1, 91] },
      { coordinates: [NaN, 1] },
    ])
      expect(mapCoordinate(point)).toBeNull();
  });
});
const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('admin trip maps: HTTP and PostGIS', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource, app: INestApplication, id: string;
  const history = { getDriverLocationHistory: jest.fn() },
    maps = { getDirections: jest.fn() };
  beforeAll(async () => {
    db = await pg.start();
    await db.query(`CREATE EXTENSION IF NOT EXISTS postgis;
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text,"lastName" text);
      CREATE TABLE vehicles(id uuid PRIMARY KEY,type text,"licensePlate" text);
      CREATE TABLE trips(id uuid PRIMARY KEY,"driverId" uuid,"vehicleId" uuid,status text,"departureLocation" text DEFAULT 'Gombe',"arrivalLocation" text DEFAULT 'Limete',
        "departurePoint" geography(Point,4326),"arrivalPoint" geography(Point,4326),"currentLocation" geography(Point,4326),"lastLocationUpdateAt" timestamp,"startedAt" timestamp,"completedAt" timestamp);`);
    const module = await Test.createTestingModule({
      controllers: [AdminTripMapController],
      providers: [
        {
          provide: AdminTripMapService,
          useValue: new AdminTripMapService(db, history as any, maps as any),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx) {
          const r = ctx.switchToHttp().getRequest();
          if (!r.headers['x-test-role']) throw new UnauthorizedException();
          r.user = {
            role: r.headers['x-test-role'],
            passwordChangeRequired: r.headers['x-test-password'] === 'required',
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  }, 90000);
  afterAll(async () => {
    if (app) await app.close();
    await pg.stop();
  }, 40000);
  beforeEach(async () => {
    await db.query('TRUNCATE trips,vehicles,users');
    id = randomUUID();
    await db.query(`INSERT INTO users VALUES($1,'Aline','Kabeya')`, [id]);
    await db.query(
      `INSERT INTO vehicles VALUES($1,'motorcycle_3_wheels','ABC123')`,
      [id],
    );
    await db.query(
      `INSERT INTO trips(id,"driverId","vehicleId",status,"departurePoint","arrivalPoint","currentLocation","lastLocationUpdateAt","startedAt")
      VALUES($1,$1,$1,'ongoing',ST_SetSRID(ST_MakePoint(15.3,-4.3),4326),ST_SetSRID(ST_MakePoint(15.36,-4.36),4326),ST_SetSRID(ST_MakePoint(15.32,-4.32),4326),now(),now()-interval '1 hour')`,
      [id],
    );
    history.getDriverLocationHistory.mockReset().mockResolvedValue(null);
    maps.getDirections
      .mockReset()
      .mockResolvedValue({
        status: 'OK',
        routes: [
          {
            overviewPolyline: '_p~iF~ps|U_ulLnnqC_mqNvxq`@',
            legs: [{ distance: 3400, duration: 600 }],
            copyrights: 'Google',
            warnings: [],
          },
        ],
      });
  });
  const get = (path: string, role = 'admin') =>
    request(app.getHttpServer())
      .get('/admin/trip-map/' + path)
      .set('x-test-role', role);

  it('returns every ongoing trip beyond the list page, with type and fresh GPS', async () => {
    await db.query(
      `INSERT INTO trips(id,"driverId",status) SELECT gen_random_uuid(),$1,'ongoing' FROM generate_series(1,125)`,
      [id],
    );
    await db.query(
      `INSERT INTO trips(id,"driverId",status) VALUES(gen_random_uuid(),$1,'completed'),(gen_random_uuid(),$1,'upcoming')`,
      [id],
    );
    const { body } = await get('ongoing').expect(200);
    expect(body.total).toBe(126);
    expect(body.items).toHaveLength(126);
    expect(body.located).toBe(1);
    expect(body.items.find((t) => t.id === id)).toMatchObject({
      vehicleType: 'motorcycle_3_wheels',
      currentPosition: { lat: -4.32, lng: 15.32 },
      positionStatus: 'fresh',
    });
    expect(body.items[0]).not.toHaveProperty('bookings');
    expect(body.items[0]).not.toHaveProperty('phone');
    expect(maps.getDirections).not.toHaveBeenCalled();
    expect(history.getDriverLocationHistory).not.toHaveBeenCalled();
  });
  it.each([
    ['old', "now()-interval '91 seconds'"],
    ['future', "now()+interval '10 seconds'"],
    ['missing', 'NULL'],
  ])(
    'never presents a %s GPS fix or departure fallback as live',
    async (_name, expression) => {
      await db.query(
        `UPDATE trips SET "lastLocationUpdateAt"=${expression} WHERE id=$1`,
        [id],
      );
      const { body } = await get('ongoing').expect(200);
      expect(body.located).toBe(0);
      expect(body.items[0].currentPosition).toBeNull();
      expect(body.items[0].departure).toEqual({ lat: -4.3, lng: 15.3 });
    },
  );
  it('removes an ended trip from the live map and does not keep its vehicle marker on the detail', async () => {
    await db.query(
      `UPDATE trips SET status='completed',"completedAt"=now() WHERE id=$1`,
      [id],
    );
    expect((await get('ongoing').expect(200)).body.items).toHaveLength(0);
    const { body } = await get(id).expect(200);
    expect(body.trip.positionStatus).toBe('ended');
    expect(body.trip.currentPosition).toBeNull();
  });
  it('limits the GPS segment to this trip, orders samples, rejects future and duplicate fixes', async () => {
    const now = Date.now();
    const point = (offset: number) => ({
      latitude: -4.31,
      longitude: 15.31,
      recordedAt: new Date(now + offset).toISOString(),
    });
    const a = point(-10000),
      b = point(-5000);
    history.getDriverLocationHistory.mockResolvedValue({
      samples: [b, point(-7200000), a, point(50000)],
      previous: a,
      current: b,
    });
    const { body } = await get(id).expect(200);
    expect(body.recentPositions.map((p) => p.recordedAt)).toEqual([
      a.recordedAt,
      b.recordedAt,
    ]);
    expect(maps.getDirections).not.toHaveBeenCalled();
  });
  it('calculates a Google route from persisted endpoints only and returns attribution', async () => {
    const { body } = await get(id + '/route').expect(200);
    expect(body).toMatchObject({
      available: true,
      distanceMeters: 3400,
      durationSeconds: 600,
      copyrights: 'Google',
    });
    expect(maps.getDirections).toHaveBeenCalledWith(
      {
        origin: { lat: -4.3, lng: 15.3 },
        destination: { lat: -4.36, lng: 15.36 },
        language: 'fr',
        alternatives: false,
      },
      { timeoutMs: 8000 },
    );
    await db.query('UPDATE trips SET "arrivalPoint"=NULL WHERE id=$1', [id]);
    maps.getDirections.mockClear();
    expect((await get(id + '/route').expect(200)).body).toEqual({
      available: false,
      reason: 'missing_coordinates',
    });
    expect(maps.getDirections).not.toHaveBeenCalled();
  });
  it('handles provider errors and missing routes without a straight line masquerading as a road', async () => {
    maps.getDirections.mockRejectedValueOnce(Error('provider down'));
    await get(id + '/route').expect(503);
    maps.getDirections.mockRejectedValueOnce(
      new BadRequestException(
        'Aucun itinéraire trouvé entre le départ et la destination',
      ),
    );
    expect((await get(id + '/route').expect(200)).body).toEqual({
      available: false,
      reason: 'no_route',
    });
  });
  it('protects GPS and routes from non-admins and validates IDs', async () => {
    for (const suffix of ['ongoing', id, id + '/route']) {
      await get(suffix, 'driver').expect(403);
      await get(suffix, 'marketer').expect(403);
      await request(app.getHttpServer())
        .get('/admin/trip-map/' + suffix)
        .expect(401);
      await get(suffix).set('x-test-password', 'required').expect(403);
    }
    await get(id, 'super_admin').expect(200);
    await get('wrong-id').expect(400);
    await get(randomUUID()).expect(404);
  });
});
