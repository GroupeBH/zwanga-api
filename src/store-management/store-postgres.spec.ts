import { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { ConfigService } from '@nestjs/config';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { AddStoreManagement1780000077000 } from '../database/migrations/1780000077000-AddStoreManagement';
import {
  STORE_ENTITIES,
  StoreMetric,
  StoreRecord,
  StoreSyncJob,
} from './store.entities';
import { StoreRepository } from './store.repository';
import { StoreConfig } from './store.config';
import type { CacheService } from '../common/services/cache.service';
import { StoreService } from './store.service';
import { StoreProviderError } from './store.types';
import { AddStoreAdministration1780000078000 } from '../database/migrations/1780000078000-AddStoreAdministration';
import { StoreOperationsService } from './store-operations.service';
import { StoreAccess } from './store.permissions';
import {
  StoreAuditLog,
  StoreReviewWorkflow,
} from './store-operations.entities';
import { UserRole } from '../users/entities/user.entity';
import { StoreAlertsService } from './store-alerts.service';
import { StoreAlertEvent, StoreAlertRule } from './store-operations.entities';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'Store Management on disposable PostgreSQL (never application .env)',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    const migration = new AddStoreManagement1780000077000();
    const administration = new AddStoreAdministration1780000078000();
    const actor = '10000000-0000-4000-8000-000000000001';
    let db: DataSource, repository: StoreRepository;
    const job = (key = 'request', task: StoreSyncJob['task'] = 'reports') => ({
      requestKey: key,
      platform: 'google' as const,
      appId: 'com.test',
      task,
      lane: task === 'reply' ? 'reviews' : task,
      actorId: actor,
      input: { from: '2026-01-01', to: '2026-01-02' },
    });
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({ entities: STORE_ENTITIES });
      await (db as any).buildMetadatas();
      await db.query(`CREATE EXTENSION "uuid-ossp";
      CREATE TABLE users(id uuid PRIMARY KEY, role text NOT NULL DEFAULT 'passenger', email text, "isActive" boolean DEFAULT true, "lastLoginAt" timestamp, "createdAt" timestamp DEFAULT now());
      CREATE TABLE app_update_clients("userId" uuid PRIMARY KEY, platform text);
      CREATE TABLE kyc_documents(id uuid DEFAULT uuid_generate_v4(), "userId" uuid, status text);
      CREATE TABLE bookings(id uuid DEFAULT uuid_generate_v4(), "passengerId" uuid, status text);
      CREATE TABLE trips(id uuid DEFAULT uuid_generate_v4(), "driverId" uuid, status text, "completedAt" timestamptz);`);
      const runner = db.createQueryRunner();
      try {
        await migration.up(runner);
        await administration.up(runner);
      } finally {
        await runner.release();
      }
      repository = new StoreRepository(db);
    });
    afterAll(async () => {
      await cluster.stop();
    });
    beforeEach(async () => {
      await db.query(
        'TRUNCATE store_alert_rules, store_alert_events, store_sync_jobs, store_records, store_metrics, users, kyc_documents, bookings, trips, app_update_clients CASCADE',
      );
      await db.query('INSERT INTO users(id) VALUES ($1)', [actor]);
    });
    it('keeps per-task freshness live on a cached dashboard and reports the actual worker for this attempt', async () => {
      const cache = { get: jest.fn(async () => ({ freshness: [], cached: true })) };
      const service = new StoreService(
        new StoreConfig(new ConfigService({
          STORE_MANAGEMENT_ENABLED: 'true',
          STORE_GOOGLE_PACKAGE_NAME: 'com.test',
          STORE_APPLE_APP_ID: '123',
        })), repository, cache as unknown as CacheService,
      );
      const filter = { platform: 'google', ...job().input } as const;
      const submit = async (task: StoreSyncJob['task']) => {
        await repository.enqueue({ ...job('auto-' + task, task), actorId: null });
        return (await repository.claim('google', 'com.test'))!;
      };
      const report = await submit('reports');
      expect(await service.dashboard(filter)).toMatchObject({
        cached: true, freshness: [{ task: 'reports', state: 'running' }],
      });
      await repository.finish(report);
      await db.query(`UPDATE store_sync_jobs SET "completedAt"=now()-interval '40 hours' WHERE id=$1`, [report.id]);
      await repository.finish(await submit('reviews'));
      await repository.finish(await submit('connection'));
      const apple = await repository.enqueue({ ...job('apple', 'reviews'), platform: 'apple', appId: '123' });
      await repository.finish((await repository.claim('apple', apple.appId))!);
      const partial = await submit('vitals');
      const execution = {
        executor: 'bullmq' as const,
        issues: [{ source: 'slowStartRateMetricSet', code: 'PROVIDER_REQUEST_REJECTED' }],
      };
      await repository.finish(partial, new StoreProviderError('STORE_PARTIAL_IMPORT'), execution);
      const alerts = (await service.alerts()).items;
      expect(alerts).toEqual(expect.arrayContaining([
        expect.objectContaining({ platform: 'google', task: 'reports', code: 'STORE_DATA_STALE_OR_MISSING' }),
        expect.objectContaining({ platform: 'apple', task: 'reports', code: 'STORE_REPORTS_NEVER_IMPORTED' }),
        expect.objectContaining({ task: 'vitals', code: 'STORE_PARTIAL_IMPORT', severity: 'critical' }),
      ]));
      expect(alerts).toHaveLength(3);
      const { freshness } = await service.dashboard(filter);
      expect(freshness).toHaveLength(4);
      expect(freshness.every((item) => item.platform === 'google')).toBe(true);
      expect(freshness.find((item) => item.task === 'vitals')?.state).toBe('failed');
      const history = await service.history({ page: 1, limit: 10 });
      expect(history.items.find((item) => item.id === partial.id)?.execution).toEqual(execution);
      const result = await service.job(partial.id);
      expect(result.execution).toEqual(execution);
      expect(result).not.toHaveProperty('input');
      await db.getRepository(StoreSyncJob).update(partial.id, { attempts: 2 });
      expect((await service.job(partial.id)).execution).toBeNull();
    });
    it('enqueues concurrent identical requests exactly once and rejects payload reuse', async () => {
      const results = await Promise.all([
        repository.enqueue(job()),
        repository.enqueue(job()),
      ]);
      expect(results[0].id).toBe(results[1].id);
      expect(await db.getRepository(StoreSyncJob).count()).toBe(1);
      await expect(
        repository.enqueue({ ...job(), task: 'reviews' }),
      ).rejects.toThrow('autre opération');
    });
    it('blocks overlapping lanes but isolates another platform and app', async () => {
      await repository.enqueue(job());
      await expect(repository.enqueue(job('other'))).rejects.toThrow(
        'déjà en cours',
      );
      await repository.enqueue({
        ...job('apple'),
        platform: 'apple',
        appId: '123',
      });
      const results = await Promise.all([
        repository.claim('google', 'com.test'),
        repository.claim('google', 'com.test'),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await repository.claim('apple', '123')).not.toBeNull();
    });
    it('replaces daily snapshots without duplicates or stale dimension rows; rejects older revisions', async () => {
      await repository.enqueue(job());
      const claimed = (await repository.claim('google', 'com.test'))!;
      const partition = {
        dataset: 'installs',
        date: '2026-01-01',
        revision: '2026-01-03',
        points: [
          {
            date: '2026-01-01',
            metric: 'google.device_installs',
            dimension: 'CD',
            value: 4,
          },
          {
            date: '2026-01-01',
            metric: 'google.device_installs',
            dimension: 'FR',
            value: 3,
          },
        ],
      };
      await repository.apply(claimed, { partitions: [partition] });
      await repository.apply(claimed, { partitions: [partition] });
      expect(await db.getRepository(StoreMetric).count()).toBe(2);
      await repository.apply(claimed, {
        partitions: [
          {
            ...partition,
            revision: '2026-01-04',
            points: [{ ...partition.points[0], value: 7 }],
          },
        ],
      });
      await repository.apply(claimed, { partitions: [partition] });
      const metrics = await db.getRepository(StoreMetric).find();
      expect(metrics).toHaveLength(1);
      expect(Number(metrics[0].value)).toBe(7);
    });
    it('fences stale workers and rolls back an invalid batch atomically', async () => {
      await repository.enqueue(job());
      const claimed = (await repository.claim('google', 'com.test'))!;
      await expect(
        repository.apply(claimed, {
          items: [
            { kind: 'review', externalId: 'a', content: { text: 'ok' } },
            { kind: 'review', externalId: '', content: {} },
          ],
        }),
      ).rejects.toThrow('INVALID_PROVIDER_RESPONSE');
      expect(await db.getRepository(StoreRecord).count()).toBe(0);
      await db.query(
        `UPDATE store_sync_jobs SET "leaseToken"=uuid_generate_v4() WHERE id=$1`,
        [claimed.id],
      );
      await expect(
        repository.apply(claimed, {
          items: [{ kind: 'app', externalId: 'a', content: {} }],
        }),
      ).rejects.toThrow('WORKER_LEASE_LOST');
      await repository.finish(claimed);
      expect(
        (
          await db
            .getRepository(StoreSyncJob)
            .findOneByOrFail({ id: claimed.id })
        ).state,
      ).toBe('running');
    });
    it('recovers reads after lease expiry, never replays an uncertain public reply', async () => {
      await repository.enqueue(job());
      const first = (await repository.claim('google', 'com.test'))!;
      await db.query(
        `UPDATE store_sync_jobs SET "leaseUntil"=now()-interval '1 minute' WHERE id=$1`,
        [first.id],
      );
      const second = (await repository.claim('google', 'com.test'))!;
      expect(second.attempts).toBe(2);
      expect(second.leaseToken).not.toBe(first.leaseToken);
      await repository.finish(second);
      await repository.enqueue(job('reply', 'reply'));
      const reply = (await repository.claim('google', 'com.test'))!;
      await db.query(
        `UPDATE store_sync_jobs SET "leaseUntil"=now()-interval '1 minute' WHERE id=$1`,
        [reply.id],
      );
      expect(await repository.claim('google', 'com.test')).toBeNull();
      expect(
        (await db.getRepository(StoreSyncJob).findOneByOrFail({ id: reply.id }))
          .state,
      ).toBe('unknown');
    });
    it('honors Retry-After and ends exhausted retries', async () => {
      await repository.enqueue(job());
      const claimed = (await repository.claim('google', 'com.test'))!;
      await repository.finish(
        claimed,
        new StoreProviderError('PROVIDER_RATE_LIMITED', true, 300),
      );
      const saved = await db
        .getRepository(StoreSyncJob)
        .findOneByOrFail({ id: claimed.id });
      expect(saved.state).toBe('pending');
      expect(saved.nextAttemptAt.getTime()).toBeGreaterThan(
        Date.now() + 290000,
      );
      expect(await repository.claim('google', 'com.test')).toBeNull();
      await db.query(
        `UPDATE store_sync_jobs SET state='running',attempts=5,"leaseUntil"=now()-interval '1 minute' WHERE id=$1`,
        [claimed.id],
      );
      await repository.claim('google', 'com.test');
      expect(
        (
          await db
            .getRepository(StoreSyncJob)
            .findOneByOrFail({ id: claimed.id })
        ).state,
      ).toBe('failed');
    });
    it('calculates cohorts from existing business data without duplicate KYC/trips or admin accounts', async () => {
      const driver = '10000000-0000-4000-8000-000000000002';
      await db.query(`UPDATE users SET "createdAt"='2026-01-01' WHERE id=$1`, [
        actor,
      ]);
      await db.query(
        `INSERT INTO users(id,role,"createdAt") VALUES ($1,'driver','2026-01-01')`,
        [driver],
      );
      await db.query(
        `INSERT INTO kyc_documents("userId",status) VALUES ($1,'approved'),($1,'approved')`,
        [actor],
      );
      await db.query(
        `INSERT INTO bookings("passengerId",status) VALUES ($1,'completed'),($1,'completed')`,
        [actor],
      );
      await db.query(
        `INSERT INTO trips("driverId",status) VALUES ($1,'completed')`,
        [driver],
      );
      const service = new StoreService(
        new StoreConfig(
          new ConfigService({
            STORE_MANAGEMENT_ENABLED: 'true',
            STORE_GOOGLE_PACKAGE_NAME: 'com.test',
          }),
        ),
        repository,
        { get: jest.fn(async () => undefined), set: jest.fn() } as any,
      );
      const result = (await service.dashboard({
        from: '2026-01-01',
        to: '2026-01-02',
      })) as any;
      expect(result.cohorts).toEqual([
        {
          date: '2026-01-01',
          registrations: 2,
          drivers: 1,
          passengers: 1,
          kycSubmitted: 1,
          kycApproved: 1,
          firstTripCompleted: 2,
        },
      ]);
      expect(result.attribution).toBe('aggregate_only');
    });
    it('keeps global and version rates separate in dashboard and preserves dated partitions', async () => {
      const draft = { ...job('vital-import', 'vitals'), input: { from: '2026-01-01', to: '2026-01-02' } };
      await repository.enqueue(draft);
      const claimed = (await repository.claim('google', 'com.test'))!;
      await repository.apply(claimed, { partitions: [
        { dataset: 'crashRateMetricSet', date: '2026-01-01', revision: '2026-01-03', points: [{ date: '2026-01-01', dimension: '{}', metric: 'google.crashRate', value: 1 }] },
        { dataset: 'crashRateMetricSet_by_version', date: '2026-01-01', revision: '2026-01-03', points: [
          { date: '2026-01-01', dimension: '{"version":"182"}', metric: 'google.crashRate', value: 2 },
          { date: '2026-01-01', dimension: '{"version":"183"}', metric: 'google.crashRate', value: 3 },
        ] },
      ] });
      const service = downloadService();
      const filter = { from: '2026-01-01', to: '2026-01-02', platform: 'google' as const };
      const global = await service.dashboard(filter) as any;
      const version = await service.dashboard({ ...filter, version: '182' }) as any;
      expect(global.series.map(row => Number(row.value))).toEqual([1]);
      expect(version.series.map(row => Number(row.value))).toEqual([2]);
      // The new snapshot request is included in idempotency; cannot repurpose an existing request key.
      await repository.enqueue({ ...job('analytics-key', 'analytics_request'), platform: 'apple', appId: '123', input: { from: '1970-01-01', to: '1970-01-01', accessType: 'ONGOING' } });
      await expect(repository.enqueue({ ...job('analytics-key', 'analytics_request'), platform: 'apple', appId: '123', input: { from: '1970-01-01', to: '1970-01-01', accessType: 'ONE_TIME_SNAPSHOT' } })).rejects.toThrow();
    });
    it('stores start-type rates idempotently without creating a dimensionless dashboard total', async () => {
      await repository.enqueue(job('slow-start', 'vitals'));
      const claimed = (await repository.claim('google', 'com.test'))!;
      const batch = { partitions: [false, true].map(byVersion => ({
        dataset: 'slowStartRateMetricSet' + (byVersion ? '_by_version' : ''),
        date: '2026-01-01', revision: '2026-01-03',
        points: ['COLD', 'WARM', 'HOT'].map((startType, index) => ({
          date: '2026-01-01', metric: 'google.slowStartRate', value: index + 1,
          dimension: JSON.stringify({ ...(byVersion ? { version: '182' } : {}), startType }),
        })),
      })) };
      await repository.apply(claimed, batch);
      await repository.apply(claimed, batch);
      expect(await db.getRepository(StoreMetric).count()).toBe(6);
      const service = downloadService();
      const filter = { from: '2026-01-01', to: '2026-01-02', platform: 'google' as const };
      for (const version of [undefined, '182']) {
        const board = await service.dashboard({ ...filter, version }) as any;
        expect(board.series).toEqual([]);
        expect(board.notes.join(' ')).toContain('COLD/WARM/HOT');
      }
      const detail = await service.metrics({ ...filter, version: '182', page: 1, limit: 25 });
      expect(detail.total).toBe(3);
      expect(detail.items.map(p => JSON.parse(p.dimension).startType).sort()).toEqual(['COLD', 'HOT', 'WARM']);
      // A complete correction replaces this dataset/day, not other breakdowns.
      await repository.apply(claimed, { partitions: [{ ...batch.partitions[1], revision: '2026-01-04',
        points: [{ ...batch.partitions[1].points[0], value: 0.5 }] }] });
      const corrected = await service.metrics({ ...filter, version: '182', page: 1, limit: 25 });
      expect(corrected.total).toBe(1);
      expect(Number(corrected.items[0].value)).toBe(0.5);
      expect(await db.getRepository(StoreMetric).count()).toBe(4);
    });
    it('does not generate false start-type threshold alerts while other rate alerts still fire', async () => {
      const config = new StoreConfig(new ConfigService({ STORE_MANAGEMENT_ENABLED: 'true', STORE_GOOGLE_PACKAGE_NAME: 'com.test' }));
      const alerts = new StoreAlertsService(config, repository, new StoreAccess(db, config));
      const [{ date }] = await db.query("SELECT (current_date-1)::text AS date");
      const ruleRepo = db.getRepository(StoreAlertRule);
      const rules = await ruleRepo.save(['google.slowStartRate', 'google.crashRate'].map(metric => ({
        name: metric, platform: 'google' as const, type: 'metric_above', metric, threshold: 4,
        severity: 'warning', enabled: true, recipients: [], email: false,
      })));
      await db.getRepository(StoreMetric).insert([
        ...['COLD', 'WARM', 'HOT'].map(startType => ({
          platform: 'google' as const, appId: 'com.test', dataset: 'slowStartRateMetricSet',
          date, metric: 'google.slowStartRate', dimension: JSON.stringify({ startType }), value: '2',
        })),
        { platform: 'google', appId: 'com.test', dataset: 'crashRateMetricSet',
          date, metric: 'google.crashRate', dimension: '{}', value: '5' },
      ]);
      await alerts.evaluate();
      await alerts.evaluate();
      const events = await db.getRepository(StoreAlertEvent).find();
      expect(events).toHaveLength(1);
      expect(events[0].ruleId).toBe(rules.find(r => r.metric === 'google.crashRate')!.id);
      expect(events[0].emailState).toBe('not_requested');
    });
    const downloadService = (
      cache: unknown = {
        get: jest.fn().mockResolvedValue(undefined),
        set: jest.fn().mockResolvedValue(undefined),
      },
    ) =>
      new StoreService(
        new StoreConfig(
          new ConfigService({
            STORE_MANAGEMENT_ENABLED: 'true',
            STORE_GOOGLE_PACKAGE_NAME: 'com.test',
            STORE_APPLE_APP_ID: '123',
          }),
        ),
        repository,
        cache as CacheService,
      );
    const downloadPoint = (overrides: Partial<StoreMetric> = {}) => ({
      platform: 'google' as const,
      appId: 'com.test',
      dataset: 'installs',
      metric: 'google.device_installs',
      date: '2026-01-01',
      dimension: JSON.stringify({ country: 'CD' }),
      value: '5',
      ...overrides,
    });
    it('reads the latest report date independently of the requested period, without duplicate breakdowns or other applications', async () => {
      await db.getRepository(StoreMetric).insert([
        downloadPoint({ importedAt: new Date('2026-01-10') }),
        downloadPoint({
          dimension: JSON.stringify({ country: 'FR' }),
          value: '2',
        }),
        downloadPoint({ date: '2026-01-03', value: '0' }),
        downloadPoint({
          date: '2026-01-04',
          value: '11',
          importedAt: new Date('2026-01-05'),
        }),
        downloadPoint({ dataset: 'installs_device', value: '100' }),
        downloadPoint({
          appId: 'com.other',
          date: '2026-01-05',
          value: '999',
        }),
        downloadPoint({ date: '2999-01-01', value: '999' }),
        downloadPoint({
          platform: 'apple',
          appId: '123',
          dataset: 'App Store Downloads',
          metric: 'apple.first_time_downloads',
          value: '3',
        }),
        downloadPoint({
          platform: 'apple',
          appId: '123',
          dataset: 'App Store Downloads',
          metric: 'apple.redownloads',
          value: '1',
        }),
        downloadPoint({
          platform: 'apple',
          appId: '123',
          dataset: 'App Store Downloads',
          metric: 'apple.updates',
          value: '100',
        }),
      ]);
      const result = await downloadService().downloads({
        from: '2026-01-01',
        to: '2026-01-03',
      });
      expect(result.metrics).toHaveLength(3);
      const android = result.metrics[0];
      expect(android.latest).toMatchObject({
        date: '2026-01-04',
        value: '11.000000',
      });
      expect(android.period).toEqual({
        value: '7.000000',
        observedDays: 2,
        expectedDays: 3,
        availability: 'partial',
      });
      expect(android.daily.map((d) => d.value)).toEqual([
        '7.000000',
        null,
        '0.000000',
      ]);
      expect(result.metrics[1].period.value).toBe('3.000000');
      expect(result.metrics[2].period.value).toBe('1.000000');
      expect(result.comparableAcrossStores).toBe(false);
      expect(result).not.toHaveProperty('total');
    });
    it('applies platform, country and version filters to both the latest point and period, and leaves unsupported intersections unavailable', async () => {
      await db.getRepository(StoreMetric).insert([
        downloadPoint(),
        downloadPoint({
          date: '2026-01-02',
          dimension: JSON.stringify({ country: 'FR' }),
          value: '7',
        }),
        downloadPoint({
          dataset: 'installs_app_version',
          dimension: JSON.stringify({ country: 'unknown', version: '175' }),
          value: '9',
        }),
      ]);
      const range = {
        from: '2026-01-01',
        to: '2026-01-03',
        platform: 'google' as const,
      };
      const country = await downloadService().downloads({
        ...range,
        country: 'CD',
      });
      expect(country.metrics).toHaveLength(1);
      expect(country.metrics[0].latest?.date).toBe('2026-01-01');
      expect(country.metrics[0].period.value).toBe('5.000000');
      const version = await downloadService().downloads({
        ...range,
        version: '175',
      });
      expect(version.metrics[0].period.value).toBe('9.000000');
      const unavailable = await downloadService().downloads({
        ...range,
        country: 'CD',
        version: '175',
      });
      expect(unavailable.metrics[0].latest).toBeNull();
      expect(unavailable.metrics[0].period.value).toBeNull();
    });
    it('keeps latest known figures visible for an empty selected period without inventing its total', async () => {
      await db.getRepository(StoreMetric).insert(downloadPoint({ value: '0' }));
      const result = await downloadService().downloads({
        platform: 'google',
        from: '2026-02-01',
        to: '2026-02-02',
      });
      expect(result.metrics[0].latest).toMatchObject({
        date: '2026-01-01',
        value: '0.000000',
      });
      expect(result.metrics[0].period).toMatchObject({
        value: null,
        availability: 'unavailable',
      });
      expect(result.metrics[0].daily.every((d) => d.value === null)).toBe(true);
    });
    it('invalidates cached counts after an import, including a correction removing every point', async () => {
      const values = new Map<string, unknown>();
      const cache = {
        get: jest.fn((key: string) => Promise.resolve(values.get(key))),
        set: jest.fn((key: string, value: unknown) => {
          values.set(key, value);
          return Promise.resolve();
        }),
      };
      const service = downloadService(cache);
      const range = {
        platform: 'google' as const,
        from: '2026-01-01',
        to: '2026-01-02',
      };
      await db.query(
        `UPDATE store_integrations SET "updatedAt"='2000-01-01' WHERE platform='google'`,
      );
      const empty = await service.downloads(range);
      expect(await service.downloads(range)).toBe(empty);
      expect(cache.set).toHaveBeenCalledTimes(1);
      await repository.enqueue(job());
      const claimed = (await repository.claim('google', 'com.test'))!;
      const partition = {
        dataset: 'installs',
        date: range.from,
        revision: '2026-01-03',
        points: [
          {
            date: range.from,
            metric: 'google.device_installs',
            dimension: '{}',
            value: 4,
          },
        ],
      };
      await repository.apply(claimed, { partitions: [partition] });
      expect((await service.downloads(range)).metrics[0].period.value).toBe(
        '4.000000',
      );
      // Make the previous generation deterministic, even on sub-ms fast machines.
      await db.query(
        `UPDATE store_integrations SET "updatedAt"='2001-01-01' WHERE platform='google'`,
      );
      await service.downloads(range);
      await repository.apply(claimed, {
        partitions: [{ ...partition, revision: '2026-01-04', points: [] }],
      });
      const corrected = await service.downloads(range);
      expect(corrected.metrics[0].latest).toBeNull();
      expect(corrected.metrics[0].period.value).toBeNull();
    });
    it('builds the growth view per store without adding breakdowns, datasets or stores together', async () => {
      const point = (overrides: Partial<StoreMetric>) => downloadPoint({ date: '2026-01-05', ...overrides });
      await db.getRepository(StoreMetric).insert([
        // Google : deux pays s'additionnent, la ventilation par appareil décrit les mêmes installations.
        point({ value: '7' }),
        point({ dimension: JSON.stringify({ country: 'FR' }), value: '3' }),
        point({ dataset: 'installs_device', value: '500' }),
        point({ date: '2026-01-02', value: '4' }),
        point({ metric: 'google.installed_base', date: '2026-01-04', value: '100' }),
        point({ metric: 'google.installed_base', date: '2026-01-06', value: '120' }),
        point({ metric: 'google.installed_base', date: '2026-01-08', value: '125' }),
        point({ dataset: 'store_performance', metric: 'google.store_visitors', value: '50' }),
        point({ dataset: 'store_performance', metric: 'google.store_acquisitions', value: '10' }),
        // Un jour sans visiteurs publiés n'entre pas dans le taux.
        point({ dataset: 'store_performance', metric: 'google.store_acquisitions', date: '2026-01-06', value: '90' }),
        point({ dataset: 'store_performance', metric: 'google.store_visitors', date: '2026-01-02', value: '40' }),
        point({ dataset: 'store_performance', metric: 'google.store_acquisitions', date: '2026-01-02', value: '4' }),
        point({ appId: 'com.other', value: '999' }),
        // Apple : deux rapports portent les suppressions, le plus complet est retenu.
        ...[
          ['App Store Discovery and Engagement', 'apple.impressions', '1000'],
          ['App Store Discovery and Engagement', 'apple.product_page_views', '200'],
          ['App Store Downloads', 'apple.first_time_downloads', '30'],
          ['App Store Installations and Deletions', 'apple.deletions', '4'],
          ['App Installations and Deletions', 'apple.deletions', '5'],
        ].map(([dataset, metric, value]) =>
          point({ platform: 'apple', appId: '123', dataset, metric, value, dimension: '{}' }),
        ),
      ]);
      const review = (platform: 'google' | 'apple', id: string, rating: number, modifiedAt: string, response: string | null = null) => ({
        platform,
        appId: platform === 'google' ? 'com.test' : '123',
        kind: 'review' as const,
        externalId: id,
        content: { rating, modifiedAt, response, text: 'avis' },
      });
      await db.getRepository(StoreRecord).save([
        review('google', 'g1', 5, '2026-01-05T10:00:00Z'),
        review('google', 'g2', 1, '2026-01-06T10:00:00Z', 'Merci'),
        review('google', 'g3', 3, '2026-01-02T10:00:00Z'),
        review('apple', 'a1', 4, '2026-01-04T10:00:00Z'),
      ]);
      await db.query(
        `INSERT INTO users(id, role, "createdAt") VALUES
         (uuid_generate_v4(), 'passenger', '2026-01-04 08:00'), (uuid_generate_v4(), 'driver', '2026-01-06 23:00'),
         (uuid_generate_v4(), 'passenger', '2026-01-03 12:00'), (uuid_generate_v4(), 'admin', '2026-01-05 12:00')`,
      );
      await db.getRepository(StoreSyncJob).insert({ ...job('growth'), state: 'succeeded', completedAt: new Date('2026-01-07T06:00:00Z') });

      const result = await downloadService().growth({ from: '2026-01-04', to: '2026-01-06' });
      expect(result).toMatchObject({ previousFrom: '2026-01-01', previousTo: '2026-01-03', days: 3, comparableAcrossStores: false });
      const [google, apple] = result.platforms;
      const metric = (p: typeof google, id: string) => p.metrics.find((m) => m.metric === id)!;
      expect(metric(google, 'google.device_installs')).toMatchObject({ current: 10, previous: 4, observedDays: 1, expectedDays: 3 });
      expect(metric(google, 'google.device_installs').daily.map((d) => d.value)).toEqual([null, 10, null]);
      // Un stock retient le dernier jour publié de la période, et le dernier connu à part.
      expect(metric(google, 'google.installed_base')).toMatchObject({
        current: 120,
        previous: null,
        latest: { date: '2026-01-08', value: 125 },
      });
      expect(google.rates[0]).toMatchObject({ id: 'google.listing_conversion', current: 20, previous: 10 });
      expect(google.reviews).toEqual({
        count: 2, unanswered: 1, average: 3, previousCount: 1, previousAverage: 3,
        ratings: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 1 },
        overall: { count: 3, average: 3 },
      });
      expect(google.countries).toEqual([{ country: 'CD', value: 7 }, { country: 'FR', value: 3 }]);
      expect(google.dataThrough).toBe('2026-01-08');
      expect(google.lastImport.reports).toEqual(new Date('2026-01-07T06:00:00Z'));
      expect(metric(apple, 'apple.deletions').current).toBe(5);
      expect(metric(apple, 'apple.impressions').current).toBe(1000);
      expect(apple.rates[0]).toMatchObject({ current: 3, previous: null });
      expect(apple.reviews).toMatchObject({ count: 1, average: 4, ratings: { 4: 1 } });
      expect(result.registrations).toEqual({ current: 2, previous: 1 });
    });
    it('migration up/down/up leaves existing business data untouched', async () => {
      const runner = db.createQueryRunner();
      try {
        await administration.down(runner);
        await migration.down(runner);
        expect(
          (await db.query('SELECT count(*)::int AS n FROM users'))[0].n,
        ).toBe(1);
        await migration.up(runner);
        await administration.up(runner);
      } finally {
        await runner.release();
      }
      expect(await db.getRepository(StoreMetric).count()).toBe(0);
    });
    it('requires another approver, fences revisions and atomically queues an approved reply', async () => {
      const config = new StoreConfig(
        new ConfigService({
          STORE_MANAGEMENT_ENABLED: 'true',
          STORE_GOOGLE_PACKAGE_NAME: 'com.test',
          STORE_GOOGLE_CLIENT_EMAIL: 'svc@test.iam.gserviceaccount.com',
          STORE_GOOGLE_PRIVATE_KEY: 'configured',
          STORE_REVIEW_REPLIES_ENABLED: 'true',
        }),
      );
      const access = new StoreAccess(db, config),
        operations = new StoreOperationsService(config, repository, access);
      const validator = '10000000-0000-4000-8000-000000000003';
      await db.query(`UPDATE users SET role='admin' WHERE id=$1`, [actor]);
      await db.query(`INSERT INTO users(id,role) VALUES ($1,'admin')`, [
        validator,
      ]);
      expect(await access.permissions(actor, UserRole.ADMIN)).not.toContain(
        'store.reviews.reply',
      );
      await operations.grant(actor, validator, { profile: 'validator' });
      expect(await access.permissions(validator, UserRole.ADMIN)).toContain(
        'store.reviews.reply',
      );
      const record = await db.getRepository(StoreRecord).save({
        platform: 'google',
        appId: 'com.test',
        kind: 'review',
        externalId: 'r1',
        content: {},
      });
      await operations.draft(actor, record.id, {
        revision: 0,
        text: 'Merci de votre retour.',
      });
      await expect(
        operations.draft(actor, record.id, { revision: 0, text: 'stale' }),
      ).rejects.toThrow();
      await operations.submit(actor, record.id, 1);
      await expect(
        operations.approve(actor, UserRole.ADMIN, record.id, { revision: 1 }),
      ).rejects.toThrow();
      await expect(
        operations.publish(validator, record.id, {
          revision: 1,
          requestId: validator,
        }),
      ).rejects.toThrow();
      await operations.approve(validator, UserRole.ADMIN, record.id, {
        revision: 1,
      });
      const queued = await operations.publish(validator, record.id, {
        revision: 1,
        requestId: validator,
      });
      expect(
        (
          await operations.publish(validator, record.id, {
            revision: 1,
            requestId: validator,
          })
        ).id,
      ).toBe(queued.id);
      await expect(
        operations.draft(actor, record.id, { revision: 1, text: 'changed' }),
      ).rejects.toThrow();
      expect(await db.getRepository(StoreSyncJob).count()).toBe(1);
      const claimed = (await repository.claim('google', 'com.test'))!;
      await repository.finish(claimed);
      expect(
        (
          await db
            .getRepository(StoreReviewWorkflow)
            .findOneByOrFail({ recordId: record.id })
        ).status,
      ).toBe('responded');
      expect(
        await db.getRepository(StoreAuditLog).count(),
      ).toBeGreaterThanOrEqual(6);
    });
    it('reconciles an uncertain public reply only after a newer matching observation, without a second send', async () => {
      const config = new StoreConfig(
        new ConfigService({
          STORE_MANAGEMENT_ENABLED: 'true',
          STORE_GOOGLE_PACKAGE_NAME: 'com.test',
        }),
      );
      const operations = new StoreOperationsService(
        config,
        repository,
        new StoreAccess(db, config),
      );
      const reply = 'Merci de votre retour.';
      const record = await db.getRepository(StoreRecord).save({
        platform: 'google',
        appId: 'com.test',
        kind: 'review',
        externalId: 'uncertain',
        content: { response: reply },
        syncedAt: new Date('2026-01-01'),
      });
      const queued = await repository.enqueue({
        ...job('reply', 'reply'),
        input: { ...job().input, recordId: record.id, reply, revision: 1 },
      });
      await db.getRepository(StoreReviewWorkflow).save({
        recordId: record.id,
        status: 'approved',
        revision: 1,
        draft: reply,
        publishedJobId: queued.id,
      });
      const claimed = (await repository.claim('google', 'com.test'))!;
      await repository.finish(
        claimed,
        new StoreProviderError(
          'PROVIDER_TEMPORARILY_UNAVAILABLE',
          false,
          0,
          true,
        ),
      );
      await expect(operations.reconcileReply(actor, record.id)).rejects.toThrow(
        'Relancez',
      );
      const completed = (
        await db.getRepository(StoreSyncJob).findOneByOrFail({ id: queued.id })
      ).completedAt!;
      await db.getRepository(StoreRecord).update(record.id, {
        syncedAt: new Date(completed.getTime() + 1000),
        // TypeORM's deep-partial conditional does not model this jsonb dictionary.
        content: {
          response: 'Un autre texte.',
        } as unknown as QueryDeepPartialEntity<StoreRecord>['content'],
      });
      await expect(operations.reconcileReply(actor, record.id)).rejects.toThrow(
        'Relancez',
      );
      await db.getRepository(StoreRecord).update(record.id, {
        content: {
          response: reply,
        } as unknown as QueryDeepPartialEntity<StoreRecord>['content'],
      });
      expect((await operations.reconcileReply(actor, record.id)).status).toBe(
        'responded',
      );
      expect(
        (
          await db
            .getRepository(StoreSyncJob)
            .findOneByOrFail({ id: queued.id })
        ).state,
      ).toBe('succeeded');
      expect(await db.getRepository(StoreSyncJob).count()).toBe(1);
      expect(await repository.claim('google', 'com.test')).toBeNull();
      expect(
        await db
          .getRepository(StoreAuditLog)
          .countBy({ action: 'review.reconciled' }),
      ).toBe(1);
    });
    it('deduplicates concurrent alerts, audits acknowledgments and preserves business rows during retention', async () => {
      const config = new StoreConfig(
        new ConfigService({
          STORE_MANAGEMENT_ENABLED: 'true',
          STORE_GOOGLE_PACKAGE_NAME: 'com.test',
          STORE_RETENTION_MONTHS: '24',
        }),
      );
      const access = new StoreAccess(db, config),
        alerts = new StoreAlertsService(config, repository, access);
      const operations = new StoreOperationsService(config, repository, access);
      const rule = await operations.rule(actor, null, {
        name: 'Avis négatif',
        platform: 'google',
        type: 'negative_review',
        threshold: 2,
        severity: 'warning',
        enabled: true,
        recipients: [],
        email: false,
      });
      const disabled = await operations.patchRule(actor, rule.id, {
        enabled: false,
      });
      expect(disabled).toMatchObject({
        enabled: false,
        threshold: 2,
        type: 'negative_review',
        platform: 'google',
      });
      await expect(
        operations.patchRule(actor, rule.id, { threshold: 6 }),
      ).rejects.toThrow();
      await operations.patchRule(actor, rule.id, { enabled: true });
      await db.getRepository(StoreRecord).save({
        platform: 'google',
        appId: 'com.test',
        kind: 'review',
        externalId: 'negative',
        content: { rating: 1, text: 'Example' },
      });
      await Promise.all([alerts.evaluate(), alerts.evaluate()]);
      expect(await db.getRepository(StoreAlertEvent).count()).toBe(1);
      const event = await db
        .getRepository(StoreAlertEvent)
        .findOneByOrFail({ platform: 'google' });
      await alerts.acknowledge(actor, event.id);
      expect(
        (await alerts.events({ page: 1, limit: 25 })).items[0].acknowledgedBy,
      ).toBe(actor);
      await db.query(
        `INSERT INTO store_metrics(platform,"appId",dataset,date,metric,dimension,value) VALUES ('google','com.test','installs','2000-01-01','google.device_installs','{}',5)`,
      );
      await alerts.retain();
      expect(await db.getRepository(StoreMetric).count()).toBe(0);
      expect(
        (await db.query('SELECT count(*)::int AS n FROM users'))[0].n,
      ).toBe(1);
    });
    it('keeps catalog references stable and records a version change only once', async () => {
      await repository.enqueue(job('catalog', 'catalog'));
      const claimed = (await repository.claim('google', 'com.test'))!;
      const item = {
        kind: 'release' as const,
        externalId: 'production',
        content: {
          track: 'production',
          releases: [{ status: 'completed', versionCodes: ['145'] }],
        },
      };
      await repository.apply(claimed, { items: [item] });
      const first = await db
        .getRepository(StoreRecord)
        .findOneByOrFail({ externalId: 'production' });
      await repository.apply(claimed, { items: [item] });
      expect(
        (
          await db
            .getRepository(StoreRecord)
            .findOneByOrFail({ externalId: 'production' })
        ).id,
      ).toBe(first.id);
      expect(
        await db
          .getRepository(StoreAuditLog)
          .countBy({ action: 'version.observed' }),
      ).toBe(1);
      await repository.apply(claimed, { items: [], replaceKinds: ['release'] });
      const inactive = await db
        .getRepository(StoreRecord)
        .findOneByOrFail({ id: first.id });
      expect(inactive.isCurrent).toBe(false);
      await repository.apply(claimed, {
        items: [item],
        replaceKinds: ['release'],
      });
      expect(
        (await db.getRepository(StoreRecord).findOneByOrFail({ id: first.id }))
          .isCurrent,
      ).toBe(true);
    });
  },
);
