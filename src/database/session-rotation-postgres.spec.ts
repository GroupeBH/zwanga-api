import { randomUUID } from 'crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { AuthService } from '../auth/auth.service';
import { User } from '../users/entities/user.entity';
import { tokenFingerprint } from '../auth/token-fingerprint';
import * as bcrypt from 'bcrypt';
import { CanonicalPhoneIdentity1780000119000 } from './migrations/1780000119000-CanonicalPhoneIdentity';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('session rotation on isolated PostgreSQL', () => {
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  let phoneSequence = 900000000;
  beforeAll(async () => {
    db = await cluster.start();
    await db.destroy();
    db.setOptions({ entities: [new EntitySchema({ name: 'User', target: User, tableName: 'users', columns: {
      id: { type: 'uuid', primary: true }, phone: { type: 'text' }, role: { type: 'text' },
      status: { type: 'text' }, isActive: { type: 'boolean' },
      refreshToken: { type: 'text', nullable: true }, accessToken: { type: 'text', nullable: true },
      fcmToken: { type: 'text', nullable: true },
      password: { type: 'text', nullable: true, select: false },
      googleId: { type: 'text', nullable: true }, appleId: { type: 'text', nullable: true },
      lastLoginAt: { type: 'timestamptz', nullable: true },
    } })] });
    await db.initialize();
    await db.query(`CREATE TABLE users (id uuid PRIMARY KEY, phone text, role text, status text,
      "isActive" boolean, "refreshToken" text, "accessToken" text, "fcmToken" text,
      password text, "googleId" text, "appleId" text, "lastLoginAt" timestamptz)`);
    await db.transaction(manager => new CanonicalPhoneIdentity1780000119000().up(manager.queryRunner!));
  }, 120000);
  afterAll(() => cluster.stop(), 40000);

  async function setup() {
    const id = randomUUID();
    const phone = `+243${++phoneSequence}`;
    await db.query(`INSERT INTO users (id,phone,role,status,"isActive","refreshToken","accessToken")
      VALUES ($1,$3,'passenger','active',true,$2,'old-access')`,
      [id, tokenFingerprint('old-refresh'), phone]);
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(done => { entered = done; });
    const gate = new Promise<void>(done => { release = done; });
    let count = 0;
    const service = Object.assign(Object.create(AuthService.prototype), {
      // Redis policy is exercised separately on disposable Redis; keep these
      // tests focused on real PostgreSQL session CAS/row-lock races.
      redisService: { getClient: () => ({ eval: jest.fn().mockResolvedValue(0) }) },
      logger: { log: jest.fn() }, configService: { get: () => undefined }, userRepository: db.getRepository(User),
      jwtService: { verifyAsync: async () => ({ sub: id }), signAsync: async () => {
        entered(); await gate; return `synthetic-${id}-${++count}`;
      } },
    });
    return { id, phone, service, started, release };
  }

  it('does not restore a session after logout commits', async () => {
    const test = await setup();
    const rejected = expect(test.service.refreshToken({ refreshToken: 'old-refresh' })).rejects.toMatchObject({ status: 401 });
    await test.started;
    await test.service.logout(test.id);
    test.release();
    await rejected;
    expect(await db.query('SELECT "refreshToken", "accessToken" FROM users WHERE id=$1', [test.id]))
      .toEqual([{ refreshToken: null, accessToken: null }]);
  });

  it('rechecks the refresh predicate after a concurrent PIN-reset transaction commits', async () => {
    const test = await setup();
    const rejected = expect(test.service.refreshToken({ refreshToken: 'old-refresh' })).rejects.toMatchObject({ status: 401 });
    await test.started;
    const runner = db.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query('UPDATE users SET "refreshToken"=NULL,"accessToken"=NULL WHERE id=$1', [test.id]);
      test.release();
      await runner.commitTransaction();
      await rejected;
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('accepts exactly one of two overlapping refreshes', async () => {
    const test = await setup();
    const results = Promise.allSettled([test.service.refreshToken({ refreshToken: 'old-refresh' }),
      test.service.refreshToken({ refreshToken: 'old-refresh' })]);
    await test.started;
    test.release();
    const settled = await results;
    expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter(result => result.status === 'rejected')).toHaveLength(1);
  });

  it('recovers concurrent/lost responses with one committed pair and refuses replay after logout', async () => {
    const test = await setup();
    const receipts = new Map<string, string>();
    test.service.configService = { get: () => 'synthetic-recovery-secret' };
    test.service.redisService = {
      get: async key => receipts.get(key) ?? null,
      compareAndSet: async (key, _expected, value) => {
        if (receipts.has(key)) return false;
        receipts.set(key, value); return true;
      },
    };
    const dto = { refreshToken: 'old-refresh', requestId: randomUUID() };
    const both = Promise.all([test.service.refreshToken(dto), test.service.refreshToken(dto)]);
    await test.started; test.release();
    const [first, second] = await both;
    expect(second).toEqual(first);
    expect(await test.service.refreshToken(dto)).toEqual(first);
    await test.service.logout(test.id);
    await expect(test.service.refreshToken(dto)).rejects.toMatchObject({ status: 401 });
    expect(await db.query('SELECT "refreshToken", "accessToken" FROM users WHERE id=$1', [test.id]))
      .toEqual([{ refreshToken: null, accessToken: null }]);
  });

  it.each(['pin', 'admin', 'google', 'apple'])(
    '%s login waiting on the user row cannot recreate sessions after recovery commits', async provider => {
      const test = await setup();
      await db.query(`UPDATE users SET password=$2, "googleId"=$1::text, "appleId"=$1::text, role=$3 WHERE id=$1::uuid`,
        [test.id, await bcrypt.hash('1234', 4), provider === 'admin' ? 'admin' : 'passenger']);
      const login = provider === 'pin' ? test.service.login({ phone: test.phone, pin: '1234' })
        : provider === 'admin' ? test.service.adminLogin({ phone: test.phone, password: '1234' })
        : provider === 'google' ? test.service.validateGoogleUser({ googleId: test.id,
          email: 'synthetic@example.invalid', firstName: 'Test', lastName: 'Compte', profilePicture: null })
        : test.service.validateAppleUser({ appleId: test.id, emailVerified: true });
      const rejected = expect(login).rejects.toMatchObject({ response: { code: 'AUTHENTICATION_CHANGED' } });
      const runner = db.createQueryRunner();
      await runner.connect();
      try {
        await Promise.race([test.started, login.then(() => {
          throw new Error('Login completed before the synchronization gate');
        })]);
        await runner.startTransaction();
        await runner.query(`UPDATE users SET password='new-hash', "googleId"=NULL, "appleId"=NULL,
          "refreshToken"=NULL, "accessToken"=NULL WHERE id=$1`, [test.id]);
        test.release();
        // Exercise PostgreSQL's predicate recheck after waiting, not only the
        // easy case where recovery has committed before the UPDATE is sent.
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const [row] = await db.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
            WHERE datname=current_database() AND wait_event_type='Lock'
            AND query LIKE 'UPDATE "users"%') AS blocked`);
          if (row.blocked) { blocked = true; break; }
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(blocked).toBe(true);
        await runner.commitTransaction();
        await rejected;
        expect(await db.query(`SELECT "accessToken", "refreshToken", "googleId", "appleId"
          FROM users WHERE id=$1`, [test.id])).toEqual([{
          accessToken: null, refreshToken: null, googleId: null, appleId: null,
        }]);
      } finally {
        test.release();
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        await login.catch(() => undefined);
      }
    }, 20000,
  );
});
