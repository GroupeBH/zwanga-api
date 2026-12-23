import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { FieldCoverage1780000157000 } from '../database/migrations/1780000157000-FieldCoverage';
import { fieldCoverage, fieldZoneDrivers } from './field-zones';
import { PartnersService } from './partners.service';
import { FieldRequestsService } from './field-requests.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('field zones: real PostGIS', () => {
  const pg = new IsolatedPostgres(bin!);
  let db: DataSource;
  let agent: string;
  const coverage = fieldCoverage({ latitude: -4.325, longitude: 15.322 })!;
  beforeAll(async () => {
    db = await pg.start();
    await db.query(`CREATE EXTENSION postgis;
      CREATE TABLE partner_members(id uuid PRIMARY KEY);
      CREATE TABLE users(id uuid PRIMARY KEY,"firstName" text DEFAULT 'Grâce',"lastName" text DEFAULT 'Kabeya',role text DEFAULT 'driver',status text DEFAULT 'active',"isActive" boolean DEFAULT true);
      CREATE TABLE referral_profiles("userId" uuid PRIMARY KEY,"referredByUserId" uuid);
      CREATE TABLE vehicles("ownerId" uuid,"isActive" boolean DEFAULT true);
      CREATE TABLE kyc_documents(id uuid DEFAULT gen_random_uuid(),"userId" uuid,status text DEFAULT 'approved',"createdAt" timestamptz DEFAULT now());
      CREATE TABLE driver_dispatch_presence("driverId" uuid PRIMARY KEY,position geography(Point,4326),"updatedAt" timestamptz,"expiresAt" timestamptz,"discoveryEnabled" boolean DEFAULT true);
      CREATE TABLE trips(id uuid DEFAULT gen_random_uuid(),"driverId" uuid,status text DEFAULT 'ongoing',"currentLocation" geography(Point,4326),"lastLocationUpdateAt" timestamptz);`);
    const runner = db.createQueryRunner();
    try { await new FieldCoverage1780000157000().up(runner); } finally { await runner.release(); }
  }, 60000);
  afterAll(async () => { await pg.stop(); });
  beforeEach(async () => {
    agent = randomUUID();
    await db.query('TRUNCATE users,referral_profiles,vehicles,kyc_documents,driver_dispatch_presence,trips,partner_members');
  });
  async function driver(distance: number, owner = agent, age = 0) {
    const id = randomUUID();
    await db.query('INSERT INTO users(id) VALUES($1)', [id]);
    await db.query('INSERT INTO referral_profiles VALUES($1,$2)', [id, owner]);
    await db.query('INSERT INTO vehicles("ownerId") VALUES($1)', [id]);
    await db.query('INSERT INTO kyc_documents("userId") VALUES($1)', [id]);
    await db.query(`INSERT INTO driver_dispatch_presence("driverId",position,"updatedAt","expiresAt") VALUES($1,
      ST_Project(ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,$4::double precision,0::double precision),now()-($5*interval '1 second'),now()+interval '1 hour')`,
    [id, coverage.longitude, coverage.latitude, distance, age]);
    return id;
  }
  const read = () => fieldZoneDrivers(db.manager, agent, coverage);

  it('limits candidate search to active public roles and masks family names', async () => {
    const candidates = new FieldRequestsService(db, {
      fieldMember: async () => ({ role: 'FIELD_AGENT' }),
    } as any, {} as any);
    await db.query(`INSERT INTO users(id, role) SELECT gen_random_uuid(), r
      FROM unnest(ARRAY['passenger','driver','admin','super_admin','marketer']) r`);
    const search = (search: string, page = 1) => candidates.candidates(agent, 'org', { search, page });
    await expect(search('Ka Ka')).rejects.toThrow();
    await expect(search('Kab Kabeya')).rejects.toThrow();
    await expect(search('Kab Grâ', 4)).rejects.toThrow();
    const { items } = await search('Kab Grâ');
    expect(items).toHaveLength(2);
    for (const item of items) expect(item).toEqual({ userId: expect.any(String), firstName: 'Grâce', lastName: 'K.' });
  });

  it('returns every own driver inside 5 km, including beyond the first 25, and excludes other agents', async () => {
    const own: string[] = [];
    for (let i=0; i<28; i++) own.push(await driver(i*100));
    own.push(await driver(4999.9));
    await driver(5000.1); await driver(0, randomUUID()); await driver(0, agent, 121);
    const rows = await read();
    expect(rows.map(row => row.userId).sort()).toEqual(own.sort());
    for (const row of rows) {
      expect(row.latitude).toBe(Number(row.latitude.toFixed(2)));
      expect(row.longitude).toBe(Number(row.longitude.toFixed(2)));
    }
    expect((await read())[0]).toMatchObject({ firstName: 'Grâce', lastNameInitial: 'K.' });
  });
  it('removes a driver moving out, does not fall back to an older nearby trip, and adds them on re-entry', async () => {
    const id = await driver(100);
    await db.query(`INSERT INTO trips("driverId","currentLocation","lastLocationUpdateAt") SELECT "driverId",position,now()-interval '30 seconds' FROM driver_dispatch_presence`);
    expect(await read()).toHaveLength(1);
    await db.query(`UPDATE driver_dispatch_presence SET position=ST_SetSRID(ST_MakePoint(16,-4.325),4326)::geography,"updatedAt"=now()`);
    expect(await read()).toEqual([]);
    await db.query(`UPDATE trips SET "currentLocation"=ST_SetSRID(ST_MakePoint($1,$2),4326)::geography,"lastLocationUpdateAt"=now()`, [coverage.longitude,coverage.latitude]);
    expect((await read()).map(row => row.userId)).toEqual([id]);
    await db.query(`UPDATE driver_dispatch_presence SET "discoveryEnabled"=false`);
    expect(await read()).toEqual([]);
  });
  it('does not expose stale, future, suspended or revoked accounts', async () => {
    await driver(100, agent, 121); await driver(100, agent, -60);
    const suspended = await driver(100);
    await db.query(`UPDATE users SET status='suspended' WHERE id=$1`, [suspended]);
    const revoked = await driver(100);
    await db.query(`INSERT INTO kyc_documents("userId",status,"createdAt") VALUES($1,'rejected',now()+interval '1 second')`, [revoked]);
    expect(await read()).toEqual([]);
  });
  it('requires own active membership and reads a changed or removed coverage on every request', async () => {
    await driver(100);
    const organization = { status: 'ACTIVE', partnerTypes: [{ type: 'FIELD_MARKETING', status: 'ACTIVE' }] };
    const member = { userId: agent, role: 'FIELD_AGENT', organization, coverage, zones: ['Gombe'] };
    const members = { manager: db.manager, findOne: jest.fn(async () => member as any), save: jest.fn(async value => value) };
    const service = new PartnersService({} as any,members as any,{} as any,{} as any,{} as any,{} as any,{} as any,{} as any);
    expect((await service.fieldZonesLive(agent,'org')).drivers).toHaveLength(1);
    await service.setFieldZones('org',agent,{zones:['Loin'],coverage:{latitude:0,longitude:0}});
    expect((await service.fieldZonesLive(agent,'org')).drivers).toEqual([]);
    await service.setFieldZones('org',agent,{zones:[],coverage:null});
    expect((await service.fieldZonesLive(agent,'org')).coverage).toBeNull();
    organization.status='SUSPENDED';
    await expect(service.fieldZonesLive(agent,'org')).rejects.toThrow();
    members.findOne.mockResolvedValue(null);
    await expect(service.fieldZonesLive(agent,'other-org')).rejects.toThrow();
  });
  it('stores only valid coverage and enforces a fixed radius in PostgreSQL', async () => {
    const id = randomUUID();
    await db.query('INSERT INTO partner_members(id,coverage) VALUES($1,$2)',[id,coverage]);
    for (const invalid of [{ ...coverage, radiusMeters: 10000 }, { ...coverage, latitude: 91 }, {}, []]) {
      await expect(db.query('UPDATE partner_members SET coverage=$1 WHERE id=$2',[JSON.stringify(invalid),id])).rejects.toThrow();
    }
    expect(fieldCoverage({latitude:0,longitude:0})).toEqual({latitude:0,longitude:0,radiusMeters:5000});
    expect(() => fieldCoverage({latitude:NaN,longitude:0})).toThrow();
    expect(() => fieldCoverage({latitude:0,longitude:181})).toThrow();
  });
});
