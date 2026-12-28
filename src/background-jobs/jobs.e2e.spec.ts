import 'reflect-metadata';
import { Injectable, INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PassportModule, PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtService } from '@nestjs/jwt';
import { APP_GUARD } from '@nestjs/core';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import {
  SmsMarketingController,
  SmsUnsubscribeController,
} from '../sms-marketing/sms.controller';
import { SmsCampaignsService } from '../sms-marketing/sms.campaigns';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { SmsOptOutsService } from '../sms-marketing/sms.opt-outs';
import { SmsAudienceDto } from '../sms-marketing/sms.dto';
import { UsersController } from '../users/users.controller';
import { DiditKycWebhookController } from '../users/webhooks/didit-kyc-webhook.controller';
import { SmsDeliveryScheduler } from '../sms-marketing/sms-delivery.scheduler';
import { KycEvidenceScheduler } from '../users/kyc-evidence/kyc-evidence.scheduler';
import { ProfileNameReviewScheduler } from '../users/profile-name/profile-name-review.scheduler';
import { UsersService } from '../users/users.service';
import { DiditKycService } from '../users/didit-kyc.service';
import { KycEvidenceController } from '../users/kyc-evidence/kyc-evidence.controller';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { JobsE2eFixture } from '../../test/jobs-e2e/fixture';
import { JobEvent, JobsRuntime, JOBS } from './jobs.runtime';
import { jobsSettings } from './jobs.config';
import { Notification } from '../notifications/entities/notification.entity';
import { isProfileNameReviewDeliverable } from '../users/profile-name/profile-name-delivery';
import { User } from '../users/entities/user.entity';
import { AdminController } from '../admin/admin.controller';
import { RedisService } from '../common/services/redis.service';
import { AdminService } from '../admin/admin.service';
import { AdminReferralsService } from '../admin/admin-referrals.service';
import { TripStatementService } from '../admin/trip-statement.service';
import { KycReviewController } from '../admin/kyc-review/kyc-review.controller';
import { KycReviewService } from '../admin/kyc-review/kyc-review.service';
import { TransactionalNotificationsSubscriber } from '../notifications/transactional-notifications.subscriber';
import { FinanceOtpService } from '../otp/finance-otp.service';

const { clientEndpoints } = require('../../test/jobs-e2e/client-modules.cjs');
const { restrictConnections } = require('../../test/load/isolation.cjs');
const secret = randomBytes(32).toString('hex');
@Injectable()
class E2eStrategy extends PassportStrategy(Strategy) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: secret,
      algorithms: ['HS256'],
    });
  }
  validate(payload: any) {
    return { userId: payload.sub, role: payload.role };
  }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => Promise<boolean>, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('E2E condition timeout');
    await wait(80);
  }
}
const integration =
  process.env.JOBS_TEST_REDIS_URL && process.env.AUDIT_TEST_POSTGRES_BIN
    ? describe
    : describe.skip;
integration(
  'BullMQ cross-client E2E: real HTTP + PostgreSQL + Redis, synthetic providers',
  () => {
    jest.setTimeout(90000);
    const f = new JobsE2eFixture();
    let app: INestApplication,
      base: string,
      client: Redis,
      smsQueue: Queue,
      kycQueue: Queue,
      nameQueue: Queue,
      expiryQueue: Queue,
      reviewQueue: Queue;
    let runtime: JobsRuntime | undefined;
    let network: ReturnType<typeof restrictConnections>;
    const events: JobEvent[] = [];
    const jwt = new JwtService({ secret });
    const token = (role = 'admin', id = f.actor) =>
      jwt.sign({ sub: id, role }, { expiresIn: '10m' });
    let admin: any, mobile: any;
    let settings: ReturnType<typeof jobsSettings>;
    const startWorker = async () => {
      if (runtime) throw new Error('Previous test worker still running');
      runtime = new JobsRuntime(
        settings,
        {
          'sms-marketing-v1': () => f.delivery.tick(),
          'kyc-evidence-v1': () => f.evidence.tick(),
          'profile-name-review-v1': () => f.nameReview.tick(f.reviewTime),
          'app-updates-v1': () => f.appUpdates.tick(),
          'ongoing-trip-expiry-v1': () => f.expiry.tick(f.reviewTime),
          'kyc-review-sync-v1': () => f.review.tick(),
          'store-imports-v1': async () => {},
          'safety-admin-sms-v1': async () => {},
        },
        (e) => events.push(e),
      );
      await runtime.start();
    };
    const stopWorker = async () => {
      await runtime?.stop();
      runtime = undefined;
    };
    async function http(
      path: string,
      method = 'GET',
      body?: any,
      auth = token(),
    ) {
      const response = await fetch(base + path, {
        method,
        headers: {
          Authorization: `Bearer ${auth}`,
          ...(body && !(body instanceof FormData)
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        body:
          body instanceof FormData
            ? body
            : body
              ? JSON.stringify(body)
              : undefined,
      });
      const text = await response.text();
      const value = text ? JSON.parse(text) : null;
      if (!response.ok)
        throw Object.assign(
          new Error(
            `HTTP ${response.status} ${path}: ${JSON.stringify(value)}`,
          ),
          { status: response.status, value },
        );
      return value;
    }
    async function invoke(
      definitions: any,
      name: string,
      input?: any,
      auth?: string,
    ) {
      const definition = definitions[name];
      const q = definition.query(input);
      const req = typeof q === 'string' ? { url: q } : q;
      const query = req.params
        ? '?' +
          new URLSearchParams(
            Object.entries(req.params).filter(
              ([, v]) => v !== undefined,
            ) as any,
          ).toString()
        : '';
      const response = await http(req.url + query, req.method, req.body, auth);
      return definition.transformResponse
        ? definition.transformResponse(response)
        : response;
    }
    async function campaign(name: string, phones: string[]) {
      const c = await invoke(admin, 'createSmsCampaign', {
        requestId: randomUUID(),
        name,
        message: 'Salut {prenom}',
        audience: { ...new SmsAudienceDto(), phones },
      });
      await f.resetBudget();
      await invoke(admin, 'testSmsCampaign', {
        id: c.id,
        revision: c.revision,
        requestId: randomUUID(),
      });
      await f.resetBudget();
      return c;
    }
    async function launch(c: any, recipients: number) {
      const args = {
        id: c.id,
        revision: c.revision,
        expectedRecipients: recipients,
        scheduledAt: null,
        requestId: randomUUID(),
      };
      await invoke(admin, 'launchSmsCampaign', args);
      return args;
    }
    beforeAll(async () => {
      for (const key of [
        'DATABASE_URL',
        'REDIS_URL',
        'JWT_SECRET',
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
      ]) {
        if (process.env[key])
          throw new Error(
            'Application/cloud environment leaked into isolated E2E',
          );
      }
      const redisUrl = new URL(process.env.JOBS_TEST_REDIS_URL!);
      if (redisUrl.hostname !== '127.0.0.1' || !redisUrl.password)
        throw new Error('Disposable Redis required');
      settings = jobsSettings(
        new ConfigService<Record<string | symbol, unknown>>({
          NODE_ENV: 'test',
          BULLMQ_REDIS_URL: process.env.JOBS_TEST_REDIS_URL,
          BULLMQ_PREFIX: `jobs-e2e-${randomUUID()}`,
        }),
      );
      await f.start();
      // Real verifyKyc method/repositories. Other AdminService domains are not
      // constructed or invoked by this focused HTTP recipe.
      const adminService = Object.assign(
        Object.create(AdminService.prototype),
        {
          logger: { log() {}, warn() {} },
          userRepository: f.db.getRepository(User),
          kycDocumentRepository: f.db.getRepository(KycDocument),
          kycReview: f.review,
        },
      );
      const module = await Test.createTestingModule({
        imports: [PassportModule],
        controllers: [
          SmsMarketingController,
          SmsUnsubscribeController,
          UsersController,
          DiditKycWebhookController,
          KycEvidenceController,
          KycReviewController,
          AdminController,
        ],
        providers: [
          { provide: RedisService, useValue: {} },
          E2eStrategy,
          { provide: APP_GUARD, useClass: JwtAuthGuard },
          { provide: APP_GUARD, useClass: RolesGuard },
          { provide: SmsCampaignsService, useValue: f.campaigns },
          { provide: SmsDeliveryService, useValue: f.delivery },
          { provide: SmsOptOutsService, useValue: f.optOuts },
          { provide: KycEvidenceService, useValue: f.evidence },
          { provide: KycReviewService, useValue: f.review },
          { provide: AdminService, useValue: adminService },
          { provide: AdminReferralsService, useValue: {} },
          { provide: TripStatementService, useValue: {} },
          // Unrelated financial routes remain fail-closed in this KYC fixture.
          {
            provide: FinanceOtpService,
            useValue: {
              verify: async () => {
                throw new Error('FINANCE_OUTSIDE_TEST_SCOPE');
              },
            },
          },
          { provide: DiditKycService, useValue: f.didit },
          {
            provide: UsersService,
            useValue: {
              getProfileSummary: async (id: string) => {
                const user = await f.db.getRepository(User).findOneOrFail({
                  where: { id }, select: { id: true, role: true, firstName: true, lastName: true },
                });
                return { user, stats: { vehicles: 0, tripsAsDriver: 0, bookingsAsPassenger: 0, messagesSent: 0 } };
              },
              updateProfile: f.users.updateProfile.bind(f.users),
              getKycStatus: (userId: string) =>
                f.db
                  .getRepository(KycDocument)
                  .findOne({ where: { userId }, order: { createdAt: 'DESC' } }),
            },
          },
        ],
      }).compile();
      app = module.createNestApplication();
      if (process.env.JOBS_E2E_CHROME) {
        app
          .getHttpAdapter()
          .get('/e2e/admin', (_req: any, res: any) =>
            res
              .type('html')
              .send(
                '<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Zwanga isolated E2E</title></head>' +
                  '<body><div id="root"></div><script src="/e2e/admin.js"></script></body></html>',
              ),
          );
        app
          .getHttpAdapter()
          .get('/e2e/admin.js', (_req: any, res: any) =>
            res.sendFile(resolve('tmp/jobs-e2e/admin.js')),
          );
        app
          .getHttpAdapter()
          .get('/favicon.ico', (_req: any, res: any) => res.status(204).send());
      }
      app.setGlobalPrefix('api/v1');
      app.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await app.listen(0, '127.0.0.1');
      const port = app.getHttpServer().address().port;
      base = `http://127.0.0.1:${port}/api/v1`;
      network = restrictConnections([
        port,
        (f.db.options as any).port,
        new URL(process.env.JOBS_TEST_REDIS_URL!).port,
      ]);
      client = new Redis({ ...settings.connection, maxRetriesPerRequest: 1 });
      smsQueue = new Queue(JOBS[0].name, {
        connection: client,
        prefix: settings.prefix,
      });
      kycQueue = new Queue(JOBS[1].name, {
        connection: client,
        prefix: settings.prefix,
      });
      nameQueue = new Queue(JOBS[2].name, {
        connection: client,
        prefix: settings.prefix,
      });
      expiryQueue = new Queue('ongoing-trip-expiry-v1', {
        connection: client,
        prefix: settings.prefix,
      });
      reviewQueue = new Queue('kyc-review-sync-v1', {
        connection: client,
        prefix: settings.prefix,
      });
      admin = clientEndpoints(
        resolve('..', 'zwanga-admin'),
        'lib/features/smsMarketing/smsMarketingApi.ts',
      );
      const { loader } = require(
        resolve('..', 'zwanga/tests/helpers/loadTypeScript.cjs'),
      );
      const loadProfile = loader({
        '@react-native-async-storage/async-storage': {},
      });
      mobile = clientEndpoints(
        resolve('..', 'zwanga'),
        'store/api/userApi.ts',
        {
          '@/features/auth/otpCountdown': { trackOtpCountdown: () => () => {} },
          './profileMapper': loadProfile('store/api/user/profileMapper.ts'),
          '@react-native-async-storage/async-storage': {},
          './syncAccountRole': {},
          './user/deleteFavoriteLocation.endpoints': {
            buildDeleteFavoriteLocationEndpoints: () => ({}),
          },
          '../../services/tokenRefresh': {},
          '../../services/tokenStorage': {},
        },
      );
    });
    afterAll(async () => {
      await stopWorker();
      await Promise.all([
        smsQueue?.close(),
        kycQueue?.close(),
        nameQueue?.close(),
        expiryQueue?.close(),
        reviewQueue?.close(),
      ]);
      client?.disconnect();
      await app?.close();
      network?.restore();
      await f.stop();
      jest.restoreAllMocks();
    });
    afterEach(async () => {
      await stopWorker();
    });
    it('admin campaign survives worker absence; cron is disabled; replay and two workers do not duplicate recipients', async () => {
      const status = await invoke(admin, 'getSmsStatus');
      expect(status).toMatchObject({ enabled: true, configured: true });
      const c = await campaign('E2E two recipients', [
        '+243900000001',
        '+243900000002',
      ]);
      const args = await launch(c, 2);
      const before = f.sent.length;
      await new SmsDeliveryScheduler(
        (f.delivery as any).config,
        f.delivery,
      ).scheduledTick();
      expect(f.sent).toHaveLength(before);
      expect((await invoke(admin, 'getSmsCampaign', c.id)).stats.queued).toBe(
        2,
      );
      await invoke(admin, 'launchSmsCampaign', args);
      await startWorker();
      const secondDelivery = new SmsDeliveryService(
        f.delivery.repository,
        f.campaigns,
        f.delivery.config,
        f.smsTransport as any,
      );
      const second = new JobsRuntime(
        settings,
        {
          'sms-marketing-v1': () => secondDelivery.tick(),
          'kyc-evidence-v1': () => f.evidence.tick(),
          'profile-name-review-v1': () => f.nameReview.tick(f.reviewTime),
          'app-updates-v1': () => f.appUpdates.tick(),
          'ongoing-trip-expiry-v1': () => f.expiry.tick(f.reviewTime),
          'kyc-review-sync-v1': async () => {},
          'store-imports-v1': async () => {},
          'safety-admin-sms-v1': async () => {},
        },
        (e) => events.push(e),
      );
      try {
        await second.start();
        for (let i = 0; i < 10; i++)
          await smsQueue.add(JOBS[0].name, { version: 1 });
        await until(
          async () =>
            (await invoke(admin, 'getSmsCampaign', c.id)).status ===
            'completed',
        );
        const result = await invoke(admin, 'getSmsCampaign', c.id);
        expect(result.stats).toMatchObject({
          recipients: 2,
          sent: 2,
          queued: 0,
          failed: 0,
        });
        expect(
          f.sent
            .slice(before)
            .map((s) => s.phone)
            .sort(),
        ).toEqual(['+243900000001', '+243900000002']);
        expect(await smsQueue.getJobSchedulersCount()).toBe(1);
      } finally {
        await second.stop();
        await secondDelivery.onModuleDestroy();
        await stopWorker();
      }
    });
    it('opt-out and cancellation before the worker wake-up prevent marketing delivery', async () => {
      await f.user('passenger', '+243900000003');
      const c = await campaign('E2E opt-out', ['+243900000003']);
      await launch(c, 1);
      await invoke(admin, 'addSmsOptOut', {
        phone: '+243900000003',
        reason: 'Synthetic opt-out',
        source: 'team',
      });
      const before = f.sent.length;
      await startWorker();
      await smsQueue.add(JOBS[0].name, { version: 1 });
      await until(
        async () =>
          (await invoke(admin, 'getSmsCampaign', c.id)).status === 'completed',
      );
      expect((await invoke(admin, 'getSmsCampaign', c.id)).stats).toMatchObject(
        { skipped: 1, sent: 0 },
      );
      expect(f.sent.length).toBe(before);
      await stopWorker();
      await f.user('passenger', '+243900000004');
      const cancelled = await campaign('E2E cancellation', ['+243900000004']);
      await launch(cancelled, 1);
      const current = await invoke(admin, 'getSmsCampaign', cancelled.id);
      await invoke(admin, 'cancelSmsCampaign', {
        id: cancelled.id,
        revision: current.revision,
      });
      const sent = f.sent.length;
      await startWorker();
      const job = await smsQueue.add(JOBS[0].name, { version: 1 });
      await until(async () => (await job.getState()) === 'completed');
      expect(f.sent.length).toBe(sent);
      expect((await invoke(admin, 'getSmsCampaign', cancelled.id)).status).toBe(
        'cancelled',
      );
      await stopWorker();
    });
    it('an uncertain provider result is not resent after worker replacement', async () => {
      await f.user('passenger', '+243900000005');
      const c = await campaign('E2E uncertain', ['+243900000005']);
      await launch(c, 1);
      f.smsResult = null;
      const before = f.sent.length;
      await startWorker();
      await smsQueue.add(JOBS[0].name, { version: 1 });
      await until(
        async () =>
          (await invoke(admin, 'getSmsCampaign', c.id)).stats.failed === 1,
      );
      await stopWorker();
      f.smsResult = true;
      await startWorker();
      const job = await smsQueue.add(JOBS[0].name, { version: 1 });
      await until(async () => (await job.getState()) === 'completed');
      expect(f.sent.length).toBe(before + 1);
      expect((await invoke(admin, 'getSmsCampaign', c.id)).stats.sent).toBe(0);
      await stopWorker();
    });
    it('mobile KYC hook -> HTTP session/sync -> durable SQL -> BullMQ archive -> admin private evidence', async () => {
      const mobileRoot = resolve('..', 'zwanga');
      const { loader } = require(
        resolve(mobileRoot, 'tests/helpers/loadTypeScript.cjs'),
      );
      const { hookHarness } = require(
        resolve(mobileRoot, 'tests/helpers/hookHarness.cjs'),
      );
      const hooks = hookHarness();
      const disk = new Map();
      const sdkCalls: string[] = [];
      const auth = token('passenger', f.passenger);
      const load = loader(
        {
          react: hooks.react,
          'expo-secure-store': {
            getItemAsync: async (k: string) => disk.get(k) ?? null,
            setItemAsync: async (k: string, v: any) => {
              disk.set(k, v);
            },
            deleteItemAsync: async (k: string) => {
              disk.delete(k);
            },
          },
          '@react-navigation/native': { useIsFocused: () => true },
          '@/services/tokenSession': { getTokenSessionVersion: () => 1 },
          'react-native': {
            Platform: { OS: 'android' },
            AppState: { currentState: 'active' },
          },
          'expo-router': { useRouter: () => ({ push: () => {} }) },
          'expo-linking': {
            createURL: () => 'zwanga://kyc/didit-return',
            parse: () => ({ queryParams: {} }),
          },
          'expo-web-browser': { maybeCompleteAuthSession() {} },
          '@/components/ui/DialogProvider': {
            useDialog: () => ({ showDialog: () => {} }),
          },
          '@/services/analytics': { trackEvent: async () => {} },
          '@didit-protocol/sdk-react-native': {
            CameraLens: { Back: 'back', Front: 'front' },
            startVerification: async (sdkToken: string) => {
              sdkCalls.push(sdkToken);
              f.providerStatus = 'Approved';
              return {
                type: 'completed',
                session: { sessionId: f.sessionId, status: 'Approved' },
              };
            },
          },
          '@/store/api/userApi': {
            useLazyGetCurrentUserQuery: () => [
              () => ({
                unwrap: async () => ({
                  id: f.passenger,
                  firstName: 'Jean',
                  lastName: 'Test',
                }),
              }),
            ],
            useCreateDiditKycSessionMutation: () => [
              (args: any) => ({
                unwrap: () =>
                  invoke(mobile, 'createDiditKycSession', args, auth),
              }),
              { isLoading: false },
            ],
            useSyncDiditKycSessionMutation: () => [
              (args: any) => ({
                unwrap: () => invoke(mobile, 'syncDiditKycSession', args, auth),
              }),
              { isLoading: false },
            ],
          },
        },
        { console },
      );
      try {
        const flow = hooks.render(() =>
          load('hooks/useDiditKycFlow.ts').useDiditKycFlow({
            sourceScreen: 'profile',
          }),
        );
        const result = await flow.startDiditKyc({
          skipLegalIdentityConfirmation: true,
        });
        expect(result?.status).toBe('approved');
        expect(sdkCalls).toEqual(['synthetic-sdk-token']);
      } finally {
        hooks.unmount();
      }
      const kyc = await invoke(mobile, 'getKycStatus', undefined, auth);
      expect(kyc.status).toBe('approved');
      let [archive] = await http(`/admin/kyc/${kyc.id}/evidence`);
      expect(archive.state).toBe('pending');
      expect(archive.revision).toBe(2);
      await new KycEvidenceScheduler(f.config, f.evidence).scheduledTick();
      expect(f.objects.size).toBe(0);
      // Provider storage failure must not undo the KYC approval or lose the SQL job.
      f.archiveFailure = true;
      await startWorker();
      const failedCapture = await kycQueue.add(JOBS[1].name, { version: 1 });
      await until(async () => (await failedCapture.getState()) === 'completed');
      [archive] = await http(`/admin/kyc/${kyc.id}/evidence`);
      expect(archive.state).toBe('pending');
      expect(
        (await invoke(mobile, 'getKycStatus', undefined, auth)).status,
      ).toBe('approved');
      await stopWorker();
      f.archiveFailure = false;
      await f.db.query(
        `UPDATE kyc_evidence_archives SET "nextAttemptAt"=now() WHERE id=$1`,
        [archive.id],
      );
      await startWorker();
      await kycQueue.add(JOBS[1].name, { version: 1 });
      await until(
        async () =>
          (await http(`/admin/kyc/${kyc.id}/evidence`))[0].state === 'ready',
      );
      const details = await http(`/admin/kyc/${kyc.id}/evidence/${archive.id}`);
      expect(details.files).toHaveLength(3);
      expect(details.attachments.map((a: any) => a.kind).sort()).toEqual([
        'original_files',
        'provider_data',
        'report',
      ]);
      const image = await fetch(
        base + `/admin/kyc/${kyc.id}/evidence/${archive.id}/files/0`,
        { headers: { Authorization: `Bearer ${token()}` } },
      );
      expect(image.status).toBe(200);
      expect(image.headers.get('cache-control')).toBe('no-store');
      expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0);
      await expect(
        http(`/admin/kyc/${kyc.id}/evidence`, 'GET', undefined, auth),
      ).rejects.toMatchObject({ status: 403 });
      await http(`/admin/kyc/${kyc.id}/evidence/${archive.id}`, 'DELETE');
      await kycQueue.add(JOBS[1].name, { version: 1 });
      await until(
        async () =>
          (await http(`/admin/kyc/${kyc.id}/evidence`))[0].state === 'purged',
      );
      expect(f.objects.size).toBe(0);
      expect(
        (await invoke(mobile, 'getKycStatus', undefined, auth)).status,
      ).toBe('approved');
    });
    (process.env.JOBS_E2E_CHROME ? it : it.skip)(
      'actual admin browser: launch without reload, fresh terminal recipients and saved audience hydration',
      async () => {
        const { IsolatedBrowser } = require('../../test/jobs-e2e/browser.cjs');
        const browser = new IsolatedBrowser();
        const origin = new URL(base).origin;
        const allowed = [
          (f.db.options as any).port,
          new URL(process.env.JOBS_TEST_REDIS_URL!).port,
          new URL(base).port,
        ];
        await f.user('passenger', '+243900000006');
        try {
          await browser.start(
            process.env.JOBS_E2E_CHROME,
            origin,
            (port: number) => {
              expect(network.count()).toBe(0);
              network.restore();
              network = restrictConnections([...allowed, port]);
            },
          );
          await browser.send('Network.setCookie', {
            name: 'accessToken',
            value: token(),
            url: origin,
            sameSite: 'Strict',
          });
          await browser.send('Page.navigate', { url: origin + '/e2e/admin' });
          await browser.until(
            "document.body.innerText.includes('Nouvelle campagne')",
          );
          await browser.click('Nouvelle campagne');
          await browser.until("!!document.querySelector('#sms-message')");
          await browser.fill(
            'input[placeholder="Promo week-end novembre"]',
            'E2E navigateur',
          );
          await browser.fill('#sms-message', 'Salut {prenom}');
          await browser.click('Liste de numéros');
          await browser.until("!!document.querySelector('#sms-phones')");
          await browser.fill('#sms-phones', '+243900000006');
          await browser.until(
            "document.body.innerText.includes('1 destinataires')",
          );
          await f.resetBudget();
          await browser.click('M’envoyer un test');
          await browser.until(
            "document.body.innerText.includes('Test envoyé le')",
          );
          const create = browser.requests.find(
            (r: any) => r.method === 'POST' && r.url.endsWith('/campaigns'),
          );
          const [saved] = await f.db.query(
            'SELECT audience FROM sms_campaigns WHERE name=$1',
            ['E2E navigateur'],
          );
          expect(JSON.parse(create.postData).audience).toEqual(saved.audience);
          expect(JSON.stringify(JSON.parse(create.postData).audience)).not.toBe(
            JSON.stringify(saved.audience),
          );
          await browser.until(
            "[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Envoyer à 1 personnes' && !b.disabled)",
          );
          expect(
            await browser.evaluate(
              "document.body.innerText.includes('Enregistrez vos modifications.')",
            ),
          ).toBe(false);
          expect(
            await browser.evaluate(
              "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Enregistrer le brouillon').disabled",
            ),
          ).toBe(true);
          // No page reload between create/test and launch: the saved draft is already clean.
          await browser.click('Envoyer à 1 personnes');
          await browser.until("!!document.querySelector('[role=alertdialog]')");
          // Confirm in the real FeedbackProvider dialog, not window.confirm.
          await browser.evaluate(
            "[...document.querySelectorAll('[role=alertdialog] button')].find(b=>b.textContent.trim()==='Envoyer à 1 personnes').click()",
          );
          await browser.until(
            "document.body.innerText.includes('Annuler la campagne')",
          );
          const [c] = await f.db.query(
            'SELECT id,status FROM sms_campaigns WHERE name=$1',
            ['E2E navigateur'],
          );
          expect(c.status).toBe('sending');
          const before = f.sent.filter(
            (s) => s.phone === '+243900000006',
          ).length;
          expect(before).toBe(0);
          await f.resetBudget();
          await startWorker();
          await smsQueue.add(JOBS[0].name, { version: 1 });
          // Wait for the actual RTK polling refresh, no forced reload or response stub.
          await browser.until(
            "document.body.innerText.includes('Terminée') && !document.body.innerText.includes('Annuler la campagne')",
            25000,
          );
          expect(
            f.sent.filter((s) => s.phone === '+243900000006'),
          ).toHaveLength(1);
          expect(browser.errors).toEqual([]);
          expect(browser.blocked).toBe(0);
          const recipients = await invoke(admin, 'getSmsRecipients', {
            id: c.id,
            page: 1,
            limit: 25,
          });
          expect(recipients.items[0].status).toBe('sent');
          await browser.until(
            "document.querySelector('tbody tr td:nth-child(2)')?.innerText.trim() === 'Envoyé'",
            5000,
          );
          await browser.screenshot(resolve('tmp/jobs-e2e/admin-completed.png'));

          // Separate unsent draft: asynchronous loading must rehydrate the raw phone field.
          await browser.click('Toutes les campagnes');
          await browser.until(
            "document.body.innerText.includes('Nouvelle campagne')",
          );
          await browser.click('Nouvelle campagne');
          await browser.until("!!document.querySelector('#sms-message')");
          await browser.fill(
            'input[placeholder="Promo week-end novembre"]',
            'E2E audience rechargée',
          );
          await browser.fill('#sms-message', 'Salut {prenom}');
          await browser.click('Liste de numéros');
          await browser.fill('#sms-phones', '+243900000006');
          await browser.click('Enregistrer le brouillon');
          await browser.until(
            "new URL(location.href).searchParams.get('campagne') !== 'nouvelle' && [...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Enregistrer le brouillon' && b.disabled)",
          );
          await browser.send('Page.reload');
          await browser.until(
            "document.querySelector('#sms-phones')?.value === '+243900000006'",
          );
          expect(
            await browser.evaluate(
              "document.body.innerText.includes('1 numéro reconnu')",
            ),
          ).toBe(true);
          await browser.screenshot(
            resolve('tmp/jobs-e2e/admin-audience-reloaded.png'),
          );
          expect(browser.errors).toEqual([]);
          expect(browser.blocked).toBe(0);
          expect(browser.serverErrors).toEqual([]);
          console.log(
            'E2E browser: launch without reload, recipient sent, audience restored; no external browser requests',
          );
        } finally {
          await browser.stop();
        }
      },
    );
    it('name-review job -> durable reminder -> mobile route -> real profile HTTP correction suppresses stale pushes', async () => {
      const id = await f.user('passenger', '+243900000007');
      // Legacy bad profile, not a new signup bypass in the application.
      await f.db.query(
        `UPDATE users SET "firstName"=$2,"lastName"=$3,"fcmToken"=$4 WHERE id=$1`,
        [id, 'XZCXZCXZ', 'ZXCXZC', 'synthetic-profile-device'],
      );
      const before = await f.db
        .getRepository(Notification)
        .count({ where: { userId: id } });
      await new ProfileNameReviewScheduler(
        f.config,
        f.nameReview,
      ).scheduledTick();
      expect(
        await f.db.getRepository(Notification).count({ where: { userId: id } }),
      ).toBe(before);
      await startWorker();
      const jobs = await Promise.all(
        Array.from({ length: 4 }, () =>
          nameQueue.add(JOBS[2].name, { version: 1 }),
        ),
      );
      await until(async () =>
        (await Promise.all(jobs.map((job) => job.getState()))).every(
          (state) => state === 'completed',
        ),
      );
      const reminders = await f.db
        .getRepository(Notification)
        .find({ where: { userId: id } });
      expect(reminders).toHaveLength(1);
      const reminder = reminders[0];
      expect(reminder).toMatchObject({
        status: 'pending',
        isAutomatic: true,
        fcmToken: '',
        data: { type: 'profile_name_review' },
      });
      expect(
        await isProfileNameReviewDeliverable(
          f.db.manager,
          reminder,
          f.reviewTime,
        ),
      ).toBe(true);
      const { loader } = require(
        resolve('..', 'zwanga/tests/helpers/loadTypeScript.cjs'),
      );
      const load = loader();
      expect(
        load(
          'features/notifications/notificationEffects.ts',
        ).notificationEffects(reminder.data),
      ).toMatchObject({
        href: '/edit-profile',
        tags: expect.arrayContaining(['User', 'Notification']),
      });
      expect(
        load('utils/notificationNavigation.ts').getNotificationHref(
          reminder.data,
        ),
      ).toBe('/edit-profile');
      const auth = token('passenger', id);
      const invalid = new FormData();
      invalid.set('firstName', 'QWERTY');
      await expect(
        invoke(mobile, 'updateUser', invalid, auth),
      ).rejects.toMatchObject({
        status: 400,
        value: { code: 'PROFILE_NAME_INVALID' },
      });
      expect(
        (await f.db.getRepository(User).findOneByOrFail({ id })).firstName,
      ).toBe('XZCXZCXZ');
      // DTO rejects mass assignment of server-owned reminder counters.
      const forged = new FormData();
      forged.set('firstName', 'Jean');
      forged.set('profileNameReminderCount', '0');
      await expect(
        invoke(mobile, 'updateUser', forged, auth),
      ).rejects.toMatchObject({ status: 400 });
      const valid = new FormData();
      valid.set('firstName', '  Jean  ');
      valid.set('lastName', 'Ng');
      const updated = await invoke(mobile, 'updateUser', valid, auth);
      expect(updated).toMatchObject({ id, firstName: 'Jean', lastName: 'Ng' });
      expect(
        await isProfileNameReviewDeliverable(
          f.db.manager,
          reminder,
          f.reviewTime,
        ),
      ).toBe(false);
      await stopWorker();
      await f.db.query(
        'UPDATE users SET "profileNameNextCheckAt"=$2 WHERE id=$1',
        [id, f.reviewTime],
      );
      await startWorker();
      const replay = await nameQueue.add(JOBS[2].name, { version: 1 });
      await until(async () => (await replay.getState()) === 'completed');
      expect(
        await f.db.getRepository(Notification).count({ where: { userId: id } }),
      ).toBe(1);
      const [state] = await f.db.query(
        'SELECT "profileNameReminderCount", "profileNameReminderFingerprint" FROM users WHERE id=$1',
        [id],
      );
      expect(state).toEqual({
        profileNameReminderCount: 0,
        profileNameReminderFingerprint: null,
      });
    });
    it('expires eligible trips and defers boarded passengers through BullMQ without dropoff, payment or duplicate notifications', async () => {
      const tripId = randomUUID(),
        bookingId = randomUUID(),
        boardedId = randomUUID(),
        boundaryId = randomUUID(),
        emptyId = randomUUID(),
        emptyBoundaryId = randomUUID();
      const age = 24 * 60 * 60 * 1000;
      for (const [id, departure] of [
        [tripId, new Date(f.reviewTime.getTime() - age - 1)],
        [boardedId, new Date(f.reviewTime.getTime() - age - 1)],
        [boundaryId, new Date(f.reviewTime.getTime() - age)],
        [emptyId, new Date(f.reviewTime.getTime() - 5 * 3600000 - 1)],
        [emptyBoundaryId, new Date(f.reviewTime.getTime() - 5 * 3600000)],
      ]) {
        await f.db.query(
          `INSERT INTO trips(id,"driverId",status,"departureDate","startedAt","departurePoint","arrivalPoint")
          VALUES($1,$2,'ongoing',$3,$3,ST_GeogFromText('POINT(15.30 -4.30)'),ST_GeogFromText('POINT(15.31 -4.31)'))`,
          [id, f.driver, departure],
        );
      }
      await f.db.query(
        `INSERT INTO bookings(id,"tripId","passengerId",status,"pickedUp","arrivalPrompt")
        VALUES($1,$2,$3,'accepted',false,'{"state":"pending"}')`,
        [bookingId, tripId, f.passenger],
      );
      await f.db.query(
        `INSERT INTO bookings("tripId","passengerId",status,"pickedUp","arrivalPrompt")
        VALUES($1,$2,'accepted',true,'{"state":"pending"}')`,
        [boardedId, f.passenger],
      );
      await f.db.query(
        `INSERT INTO bookings("tripId","passengerId",status) VALUES($1,$2,'pending')`,
        [boundaryId, f.passenger],
      );
      try {
        f.maps.getDirections.mockClear();
        await startWorker();
        const job = await expiryQueue.add(expiryQueue.name, { version: 1 });
        await until(async () => (await job.getState()) === 'completed');
        const [trip] = await f.db.query(
          'SELECT status,"expiredAt","completedAt","expiryRoadDistanceMeters" FROM trips WHERE id=$1',
          [tripId],
        );
        expect(trip).toMatchObject({
          status: 'expired',
          expiredAt: f.reviewTime,
          completedAt: null,
          expiryRoadDistanceMeters: 24999,
        });
        const [booking] = await f.db.query(
          'SELECT * FROM bookings WHERE id=$1',
          [bookingId],
        );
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
            await f.db.query('SELECT status FROM trips WHERE id=$1', [
              boundaryId,
            ])
          )[0].status,
        ).toBe('ongoing');
        expect(
          (
            await f.db.query('SELECT status FROM trips WHERE id=$1', [
              emptyBoundaryId,
            ])
          )[0].status,
        ).toBe('ongoing');
        expect(
          (
            await f.db.query(
              'SELECT status,"expirationReason","expiryRoadDistanceMeters","completedAt" FROM trips WHERE id=$1',
              [emptyId],
            )
          )[0],
        ).toMatchObject({
          status: 'expired',
          expirationReason: 'empty_ongoing_trip_over_5h',
          expiryRoadDistanceMeters: null,
          completedAt: null,
        });
        const replay = await expiryQueue.add(expiryQueue.name, { version: 1 });
        await until(async () => (await replay.getState()) === 'completed');
        expect(f.maps.getDirections).toHaveBeenCalledTimes(2);
        const [boarded] = await f.db.query(
          `SELECT t.status, t."expiredAt", t."completedAt", b.status AS booking,
            b."pickedUp", b."droppedOff", b."paymentStatus", b."arrivalPrompt"
          FROM trips t JOIN bookings b ON b."tripId"=t.id WHERE t.id=$1`,
          [boardedId],
        );
        expect(boarded).toEqual({
          status: 'ongoing',
          expiredAt: null,
          completedAt: null,
          booking: 'accepted',
          pickedUp: true,
          droppedOff: false,
          paymentStatus: 'pending',
          arrivalPrompt: { state: 'pending' },
        });
        const reviews = await f.db.query(
          `SELECT "userId", data->>'type' AS type FROM notifications
          WHERE "eventKey" LIKE $1 OR "eventKey" LIKE $2`,
          [
            `trip-expiry-review:v1:${boardedId}:%`,
            `trip-expiry:v1:${boardedId}:%`,
          ],
        );
        expect(reviews.map((n: any) => n.userId).sort()).toEqual(
          [f.driver, f.passenger].sort(),
        );
        for (const review of reviews)
          expect(review.type).toBe('trip_expiry_review_required');
        const notices = await f.db.query(
          'SELECT "userId",status FROM notifications WHERE "eventKey" LIKE $1',
          [`trip-expiry:v1:${tripId}:%`],
        );
        expect(notices).toHaveLength(2);
        expect(notices.map((n: any) => n.userId).sort()).toEqual(
          [f.driver, f.passenger].sort(),
        );
        expect(notices.every((n: any) => n.status === 'pending')).toBe(true);
        const emptyNotices = await f.db.query(
          'SELECT "userId",status FROM notifications WHERE "eventKey" LIKE $1',
          [`trip-expiry:v1:${emptyId}:%`],
        );
        expect(emptyNotices).toEqual([{ userId: f.driver, status: 'pending' }]);
      } finally {
        await stopWorker();
        // Own disposable fixture IDs only; leave no candidates for the standalone smoke worker.
        await f.db.query('DELETE FROM bookings WHERE "tripId" IN ($1,$2,$3)', [
          tripId,
          boundaryId,
          boardedId,
        ]);
        await f.db.query('DELETE FROM trips WHERE id IN ($1,$2,$3,$4,$5)', [
          tripId,
          boundaryId,
          emptyId,
          emptyBoundaryId,
          boardedId,
        ]);
      }
    });
    it('admin decision survives a lost Didit response, reconciles in BullMQ and exposes confirmed mobile status with one queued notification', async () => {
      f.providerStatus = 'In Review';
      const kyc = await f.db.transaction((manager) =>
        manager.getRepository(KycDocument).save({
          userId: f.passenger,
          provider: 'didit' as any,
          status: 'pending' as any,
          diditSessionId: f.sessionId,
          diditSessionStatus: 'In Review',
        }),
      );
      const subscriber = new TransactionalNotificationsSubscriber(f.db);
      const definitions = clientEndpoints(
        resolve('..', 'zwanga-admin'),
        'lib/features/kyc/kycReviewApi.ts',
      );
      const passengerAuth = token('passenger', f.passenger);
      const notices = () =>
        f.db.query(
          'SELECT status,data FROM notifications WHERE "eventKey" LIKE $1',
          [`kyc:${kyc.id}:%`],
        );
      const writeCount = f.reviewWrites.length;
      try {
        await expect(
          invoke(definitions, 'getDiditReview', kyc.id, passengerAuth),
        ).rejects.toMatchObject({ status: 403 });
        const anonymous = await fetch(base + `/admin/kyc/${kyc.id}/review`);
        expect(anonymous.status).toBe(401);
        await anonymous.body?.cancel();
        const dossier = await invoke(definitions, 'getDiditReview', kyc.id);
        expect(dossier).toMatchObject({
          fresh: true,
          canDecide: true,
          localStatus: 'pending',
        });
        expect(JSON.stringify(dossier)).not.toContain('media.didit.test');
        const input = {
          kycId: kyc.id,
          approved: true,
          reason: 'Synthetic evidence reviewed for integration test',
          operationId: randomUUID(),
          reviewVersion: dossier.reviewVersion,
        };
        f.reviewPermissionDenied = true;
        const denied = await invoke(definitions, 'decideDiditReview', input);
        expect(denied).toMatchObject({
          status: 'pending',
          synchronization: {
            state: 'blocked',
            errorCode: 'DIDIT_WRITE_PERMISSION_REQUIRED',
          },
        });
        expect(f.reviewWrites.length).toBe(writeCount);
        expect(await notices()).toHaveLength(0);
        f.reviewPermissionDenied = false;
        f.reviewResponseLost = true;
        const uncertain = await invoke(definitions, 'retryDiditReview', {
          kycId: kyc.id,
          operationId: input.operationId,
        });
        expect(uncertain).toMatchObject({
          status: 'pending',
          synchronization: { state: 'pending' },
        });
        expect(f.providerStatus).toBe('Approved');
        expect(
          (await invoke(mobile, 'getKycStatus', undefined, passengerAuth))
            .status,
        ).toBe('pending');
        await expect(
          invoke(definitions, 'decideDiditReview', {
            ...input,
            approved: false,
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await notices()).toHaveLength(0);
        await f.db.query(
          'UPDATE kyc_admin_decisions SET "nextAttemptAt"=now() WHERE id=$1',
          [input.operationId],
        );
        // Backend-first rollout: neither HTTP retries nor BullMQ may apply an
        // existing uncertain arbitration while the compatible admin is absent.
        f.config.set('DIDIT_ADMIN_REVIEW_ENABLED', 'false');
        await expect(
          invoke(definitions, 'retryDiditReview', {
            kycId: kyc.id,
            operationId: input.operationId,
          }),
        ).rejects.toMatchObject({ status: 503 });
        await startWorker();
        const pausedWakeup = await reviewQueue.add(reviewQueue.name, {
          version: 1,
        });
        await until(
          async () => (await pausedWakeup.getState()) === 'completed',
        );
        expect(
          (await f.reviewRepository.operation(input.operationId))?.state,
        ).toBe('pending');
        expect(f.reviewWrites.length).toBe(writeCount + 1);
        expect(await notices()).toHaveLength(0);
        f.config.set('DIDIT_ADMIN_REVIEW_ENABLED', 'true');
        const wakeup = await reviewQueue.add(reviewQueue.name, { version: 1 });
        await until(async () => (await wakeup.getState()) === 'completed');
        expect(
          (await f.reviewRepository.operation(input.operationId))?.state,
        ).toBe('synced');
        expect(
          (await invoke(mobile, 'getKycStatus', undefined, passengerAuth))
            .status,
        ).toBe('approved');
        expect(f.reviewWrites.slice(writeCount)).toEqual([
          { operationId: input.operationId, status: 'Approved' },
        ]);
        expect(await notices()).toEqual([
          expect.objectContaining({
            status: 'pending',
            data: expect.objectContaining({
              type: 'kyc_approved',
              kycId: kyc.id,
            }),
          }),
        ]);
        await invoke(definitions, 'retryDiditReview', {
          kycId: kyc.id,
          operationId: input.operationId,
        });
        const replay = await reviewQueue.add(reviewQueue.name, { version: 1 });
        await until(async () => (await replay.getState()) === 'completed');
        expect(f.reviewWrites.length).toBe(writeCount + 1);
        expect(await notices()).toHaveLength(1);
        expect(
          await f.db.query(
            'SELECT action FROM kyc_admin_review_access WHERE "kycId"=$1',
            [kyc.id],
          ),
        ).toHaveLength(1);
      } finally {
        await stopWorker();
        subscriber.onModuleDestroy();
        f.reviewPermissionDenied = false;
        f.reviewResponseLost = false;
        f.config.set('DIDIT_ADMIN_REVIEW_ENABLED', 'true');
      }
    });
    it('exposes queue monitoring without storing identities, messages or documents in jobs', async () => {
      if (!runtime) await startWorker();
      await runtime!.maintain();
      expect(runtime!.healthy()).toBe(true);
      expect(events.some((e) => e.event === 'heartbeat')).toBe(true);
      expect(
        events.some(
          (e) => e.event === 'queue-metrics' && e.queue === JOBS[1].name,
        ),
      ).toBe(true);
      for (const q of [
        smsQueue,
        kycQueue,
        nameQueue,
        expiryQueue,
        reviewQueue,
      ]) {
        const jobs = await q.getJobs([
          'completed',
          'failed',
          'wait',
          'delayed',
          'active',
        ]);
        expect(jobs.length).toBeGreaterThan(0);
        expect(
          jobs.every((job) => JSON.stringify(job.data) === '{"version":1}'),
        ).toBe(true);
        expect(await q.getFailedCount()).toBe(0);
        console.log(
          'E2E queue summary',
          q.name,
          await q.getJobCounts(
            'completed',
            'failed',
            'wait',
            'active',
            'delayed',
          ),
        );
      }
      expect(network.count()).toBe(0);
    });
    it('boots the built standalone worker, serves health/EMF only, then drains on its shutdown handler', async () => {
      const {
        workerProcessSmoke,
      } = require('../../test/jobs-e2e/worker-process.cjs');
      const result = await workerProcessSmoke(
        f.db.options,
        process.env.JOBS_TEST_REDIS_URL,
        (port: number) => {
          expect(network.count()).toBe(0);
          network.restore();
          network = restrictConnections([
            port,
            (f.db.options as any).port,
            new URL(base).port,
            new URL(process.env.JOBS_TEST_REDIS_URL!).port,
          ]);
        },
      );
      expect(result).toMatchObject({
        health: 200,
        businessRoute: 404,
        exitCode: 0,
        completedQueues: JOBS.map((job) => job.name),
      });
      console.log('E2E standalone worker', result);
    });
  },
);
