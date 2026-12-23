import { DataSource, EntitySchema } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import sharp = require('sharp');
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { IsolatedPostgres } from '../isolated-postgres';
import { User } from '../../src/users/entities/user.entity';
import { KycDocument } from '../../src/users/entities/kyc-document.entity';
import { CanonicalPhoneIdentity1780000119000 } from '../../src/database/migrations/1780000119000-CanonicalPhoneIdentity';
import { SmsMarketing1780000149000 } from '../../src/database/migrations/1780000149000-SmsMarketing';
import { FieldReferralSms1780000161000 } from '../../src/database/migrations/1780000161000-FieldReferralSms';
import { KycEvidenceArchive1780000061000 } from '../../src/database/migrations/1780000061000-KycEvidenceArchive';
import { KycEvidenceIndefiniteRetention1780000062000 } from '../../src/database/migrations/1780000062000-KycEvidenceIndefiniteRetention';
import { DiditFullEvidence1780000146000 } from '../../src/database/migrations/1780000146000-DiditFullEvidence';
import { ManualKycEvidence1780000147000 } from '../../src/database/migrations/1780000147000-ManualKycEvidence';
import { SmsRepository } from '../../src/sms-marketing/sms.repository';
import { SmsMarketingConfig } from '../../src/sms-marketing/sms.config';
import { SmsAudienceService } from '../../src/sms-marketing/sms.audience';
import { SmsCampaignsService } from '../../src/sms-marketing/sms.campaigns';
import { SmsDeliveryService } from '../../src/sms-marketing/sms.delivery';
import { SmsOptOutsService } from '../../src/sms-marketing/sms.opt-outs';
import { KycEvidenceRepository } from '../../src/users/kyc-evidence/kyc-evidence.repository';
import { KycEvidenceStorage } from '../../src/users/kyc-evidence/kyc-evidence.storage';
import { KycEvidenceService } from '../../src/users/kyc-evidence/kyc-evidence.service';
import { DiditFullCollector } from '../../src/users/kyc-evidence/didit-full-collector';
import { DiditKycService } from '../../src/users/didit-kyc.service';
import { UsersService } from '../../src/users/users.service';
import { Vehicle } from '../../src/vehicles/entities/vehicle.entity';
import { Notification } from '../../src/notifications/entities/notification.entity';
import { ProfileNameReview1780000151000 } from '../../src/database/migrations/1780000151000-ProfileNameReview';
import { ProfileNameReviewService } from '../../src/users/profile-name/profile-name-review.service';
import { AppUpdateJobsService } from '../../src/app-updates/app-update-jobs.service';
import { AppUpdateDispatchService } from '../../src/app-updates/app-update-dispatch.service';
import { InstallationUpdateDispatchService } from '../../src/app-updates/installation-update-dispatch.service';
import { OngoingTripExpiry1780000155000 } from '../../src/database/migrations/1780000155000-OngoingTripExpiry';
import { TripLifecycleGuards1780000171000 } from '../../src/database/migrations/1780000171000-TripLifecycleGuards';
import { TripExpiryTransition1780000183000 } from '../../src/database/migrations/1780000183000-TripExpiryTransition';
import { OngoingTripExpiryService } from '../../src/trips/ongoing-expiry/ongoing-trip-expiry.service';
import { TypeOrmOngoingTripExpiryRepository } from '../../src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository';
import { DiditAdminReview1780000156000 } from '../../src/database/migrations/1780000156000-DiditAdminReview';
import { KycReviewRepository } from '../../src/admin/kyc-review/kyc-review.repository';
import { KycReviewService } from '../../src/admin/kyc-review/kyc-review.service';
import { DiditReviewTransport } from '../../src/admin/kyc-review/didit-review.transport';
import { DiditArchiveTransport } from '../../src/users/kyc-evidence/didit-archive.transport';

/** Small identity fixture, not a replacement for running every production migration.
 * Real repositories/transactions; relationships outside the exercised flow are omitted.
 * Only the ephemeral cluster created below is ever synchronized. */
const nullable = (type: any) => ({ type, nullable: true });
const entities = [
  new EntitySchema<any>({
    name: 'User',
    target: User,
    tableName: 'users',
    columns: {
      id: { type: 'uuid', primary: true, generated: 'uuid' },
      phone: nullable('text'),
      role: { type: 'text', default: 'passenger' },
      firstName: nullable('text'),
      lastName: nullable('text'),
      gender: nullable('text'),
      profilePicture: nullable('text'),
      fcmToken: { ...nullable('text'), select: false },
      email: nullable('text'),
      isActive: { type: 'boolean', default: true },
      isPhoneVerified: { type: 'boolean', default: true },
      isDriver: { type: 'boolean', default: false },
      status: { type: 'text', default: 'active' },
      deletedAt: nullable('timestamptz'),
      lastLoginAt: nullable('timestamp'),
      driverOnboardingRequestedAt: nullable('timestamp'),
      driverActivatedAt: nullable('timestamp'),
      createdAt: { type: 'timestamp', createDate: true },
    },
    relations: {
      vehicles: {
        type: 'one-to-many',
        target: 'Vehicle',
        inverseSide: 'owner',
      },
      kycDocuments: {
        type: 'one-to-many',
        target: 'KycDocument',
        inverseSide: 'user',
      },
    },
  }),
  new EntitySchema<any>({
    name: 'Vehicle',
    target: Vehicle,
    tableName: 'vehicles',
    columns: {
      id: { type: 'uuid', primary: true, generated: 'uuid' },
      userId: { type: 'uuid' },
      ownerId: nullable('uuid'),
      isActive: { type: 'boolean', default: true },
    },
    relations: {
      owner: {
        type: 'many-to-one',
        target: 'User',
        joinColumn: { name: 'userId' },
      },
    },
  }),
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
      errorMessage: nullable('text'),
    },
  }),
  new EntitySchema<any>({
    name: 'KycDocument',
    target: KycDocument,
    tableName: 'kyc_documents',
    columns: {
      id: { type: 'uuid', primary: true, generated: 'uuid' },
      userId: { type: 'uuid' },
      status: { type: 'text', default: 'pending' },
      provider: { type: 'text', default: 'didit' },
      diditSessionId: nullable('text'),
      diditSessionNumber: nullable('integer'),
      diditWorkflowId: nullable('text'),
      diditVendorData: nullable('text'),
      diditSessionStatus: nullable('text'),
      diditLastSyncedAt: nullable('timestamp'),
      providerMetadata: nullable('jsonb'),
      rejectionReason: nullable('text'),
      reviewedBy: nullable('uuid'),
      reviewedAt: nullable('timestamp'),
      createdAt: { type: 'timestamp', createDate: true },
      updatedAt: { type: 'timestamp', updateDate: true },
    },
    relations: {
      user: {
        type: 'many-to-one',
        target: 'User',
        joinColumn: { name: 'userId' },
      },
    },
  }),
];

export class JobsE2eFixture {
  readonly cluster = new IsolatedPostgres(process.env.AUDIT_TEST_POSTGRES_BIN!);
  readonly config = new ConfigService({
    NODE_ENV: 'test',
    BULLMQ_ENABLED: 'true',
    SMS_MARKETING_ENABLED: 'true',
    SMS_MARKETING_LINK_HOST: 'z.test',
    SMS_MARKETING_OPT_OUT_BASE_URL: 'https://z.test/s/',
    SMS_MARKETING_RATE_PER_SECOND: '20',
    SMS_MARKETING_SENDING_WINDOW: '00:00-23:59',
    DIDIT_KYC_ENABLED: 'true',
    DIDIT_ADMIN_REVIEW_ENABLED: 'true',
    DIDIT_API_KEY: 'synthetic-key',
    DIDIT_WORKFLOW_ID: 'synthetic-workflow',
    DIDIT_KYC_ARCHIVE_ENABLED: 'true',
    DIDIT_KYC_ARCHIVE_FULL_DATA_ENABLED: 'true',
    DIDIT_KYC_ARCHIVE_RETENTION_DAYS: '1095',
    DIDIT_KYC_MEDIA_HOSTS: 'media.didit.test',
    AWS_REGION: 'eu-central-1',
    AWS_S3_BUCKET_NAME: 'synthetic-private',
  });
  db!: DataSource;
  campaigns!: SmsCampaignsService;
  delivery!: SmsDeliveryService;
  optOuts!: SmsOptOutsService;
  evidence!: KycEvidenceService;
  evidenceRepo!: KycEvidenceRepository;
  didit!: DiditKycService;
  users!: UsersService;
  nameReview!: ProfileNameReviewService;
  appUpdates!: AppUpdateJobsService;
  expiry!: OngoingTripExpiryService;
  review!: KycReviewService;
  reviewRepository!: KycReviewRepository;
  reviewResponseLost = false;
  reviewPermissionDenied = false;
  readonly reviewWrites: { operationId: string; status: string }[] = [];
  // Only the routing provider is simulated; claims, expiry and notifications are SQL.
  readonly maps = {
    getDirections: jest.fn(async () => ({
      routes: [{ legs: [{ distance: 24999 }] }],
    })),
  };
  readonly reviewTime = new Date('2030-01-15T10:00:00Z');
  actor!: string;
  passenger!: string;
  driver!: string;
  providerStatus = 'Not Started';
  readonly sessionId = randomUUID();
  readonly exportId = randomUUID();
  readonly objects = new Map<string, Buffer>();
  readonly sent: { phone: string; text: string }[] = [];
  smsResult: boolean | null = true;
  archiveFailure = false;
  readonly smsTransport = {
    configured: () => true,
    send: async (phone: string, text: string) => {
      this.sent.push({ phone, text });
      return {
        accepted: this.smsResult,
        code:
          this.smsResult === null ? 'PROVIDER_UNCERTAIN' : 'PROVIDER_REJECTED',
      };
    },
  };
  async start() {
    const initial = await this.cluster.start();
    const options = initial.options;
    await initial.destroy();
    this.db = this.cluster.source = new DataSource({
      ...options,
      entities,
      synchronize: false,
    });
    await this.db.initialize();
    await this.db.synchronize();
    await this.db.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
      CREATE EXTENSION postgis;
      CREATE TABLE partner_organizations(id uuid PRIMARY KEY);
      CREATE TYPE trips_status_enum AS ENUM ('upcoming','ongoing','completed','cancelled');
      CREATE TABLE trips(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"driverId" uuid,
        status trips_status_enum,"tripRequestId" varchar,"departureDate" timestamp,"startedAt" timestamp,
        "completedAt" timestamp,"departurePoint" geography(Point,4326),"arrivalPoint" geography(Point,4326),
        "updatedAt" timestamp DEFAULT now());
      CREATE TABLE bookings(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"passengerId" uuid,"tripId" uuid,status text,
        "pickedUp" boolean DEFAULT false,"droppedOff" boolean DEFAULT false,"droppedOffAt" timestamp,
        "pickedUpAt" timestamp,"pickedUpConfirmedByPassenger" boolean DEFAULT false,"pickedUpConfirmedAt" timestamp,
        "paymentMode" text DEFAULT 'points',"paymentTransactionId" uuid,"paymentReference" text,
        "mixedPaymentAt" timestamptz,"mixedTokenAmount" numeric DEFAULT 0,
        "droppedOffConfirmedByPassenger" boolean DEFAULT false,"droppedOffConfirmedAt" timestamp,
        "arrivalPrompt" jsonb,"updatedAt" timestamp DEFAULT now(),"paymentStatus" text DEFAULT 'pending',
        "paymentAmount" numeric DEFAULT 5000,"cashReceivedAt" timestamp);
      CREATE TABLE trip_requests(id uuid PRIMARY KEY,"tripId" varchar,"passengerId" uuid NOT NULL,status text,"updatedAt" timestamp);
      CREATE TABLE subscriptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"userId" uuid,status text,"startDate" timestamptz,"endDate" timestamptz);`);
    for (const migration of [
      new CanonicalPhoneIdentity1780000119000(),
      new SmsMarketing1780000149000(),
      new FieldReferralSms1780000161000(),
      new KycEvidenceArchive1780000061000(),
      new KycEvidenceIndefiniteRetention1780000062000(),
      new DiditFullEvidence1780000146000(),
      new ManualKycEvidence1780000147000(),
      new ProfileNameReview1780000151000(),
      new OngoingTripExpiry1780000155000(),
      new TripLifecycleGuards1780000171000(),
      new TripExpiryTransition1780000183000(),
      new DiditAdminReview1780000156000(),
    ]) {
      await this.db.transaction((m) => migration.up(m.queryRunner!));
    }
    this.actor = await this.user('admin', '+243900000010');
    this.passenger = await this.user('passenger', '+243900000001');
    this.driver = await this.user('driver', '+243900000002');
    this.nameReview = new ProfileNameReviewService(this.db);
    this.expiry = new OngoingTripExpiryService(
      new TypeOrmOngoingTripExpiryRepository(this.db),
      this.maps as any,
    );
    // This fixture does not enable announcements. The real handler must be a
    // safe no-op without touching tables not included in this small database.
    this.appUpdates = new AppUpdateJobsService(
      new AppUpdateDispatchService(this.db, this.config),
      new InstallationUpdateDispatchService(this.db, this.config),
    );
    // The profile write path, identity validation and repositories are real.
    // Unrelated services are not invoked; file/provider I/O stays disabled.
    this.users = new UsersService(
      this.db.getRepository(User),
      this.db.getRepository(KycDocument),
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      this.db.getRepository(Vehicle),
      {} as any,
      {} as any,
      {} as any,
      this.db,
      this.config,
    );
    const smsConfig = new SmsMarketingConfig(this.config);
    // Deterministic sending-window seam only; all budgets and SQL claims stay real.
    jest.spyOn(smsConfig, 'open').mockReturnValue(true);
    const repository = new SmsRepository(this.db, smsConfig);
    this.campaigns = new SmsCampaignsService(
      repository,
      new SmsAudienceService(smsConfig),
      smsConfig,
      this.smsTransport as any,
    );
    this.delivery = new SmsDeliveryService(
      repository,
      this.campaigns,
      smsConfig,
      this.smsTransport as any,
    );
    this.optOuts = new SmsOptOutsService(repository);
    this.evidenceRepo = new KycEvidenceRepository(this.db, this.config);
    this.didit = new DiditKycService(
      this.db.getRepository(User),
      this.db.getRepository(KycDocument),
      this.config,
      this.db,
      this.evidenceRepo,
    );
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#345678' },
    })
      .png()
      .toBuffer();
    const media = { image: async () => png };
    const api = {
      decision: async () => {
        if (this.archiveFailure)
          throw new Error('synthetic archive unavailable');
        return this.decision();
      },
      user: async () => ({
        vendor_data: this.passenger,
        comments: ['Synthetic only'],
      }),
      report: async () => Buffer.from('%PDF-synthetic'),
      startExport: async () => ({
        session_id: this.sessionId,
        export_id: this.exportId,
        status: 'PENDING',
      }),
      exportStatus: async () => ({
        session_id: this.sessionId,
        export_id: this.exportId,
        status: 'READY',
        size_bytes: 4,
        download_url: 'https://media.didit.test/file.zip',
      }),
      originals: async () => Readable.from([Buffer.from('PK\x05\x06')]),
    };
    jest.spyOn(S3Client.prototype, 'send').mockImplementation((async (
      command: any,
    ) => {
      const key = command.input.Key;
      if (command instanceof PutObjectCommand) {
        if (this.objects.has(key)) throw new Error('PreconditionFailed');
        const body = command.input.Body;
        if (body instanceof Readable) {
          const chunks: Buffer[] = [];
          for await (const chunk of body) chunks.push(Buffer.from(chunk));
          this.objects.set(key, Buffer.concat(chunks));
        } else this.objects.set(key, Buffer.from(body as Buffer));
        return {};
      }
      if (command instanceof GetObjectCommand) {
        const data = this.objects.get(key);
        if (!data) throw new Error('NoSuchKey');
        return { Body: Readable.from([data]), ContentLength: data.length };
      }
      if (command instanceof ListObjectVersionsCommand)
        return {
          Versions: [...this.objects.keys()]
            .filter((k) => k.startsWith(command.input.Prefix!))
            .map((Key) => ({ Key, VersionId: 'null' })),
        };
      if (command instanceof DeleteObjectCommand) {
        this.objects.delete(key);
        return {};
      }
      throw new Error('Unexpected S3 command');
    }) as any);
    const storage = new KycEvidenceStorage(this.config);
    const collector = new DiditFullCollector(
      api as any,
      media as any,
      storage,
      this.evidenceRepo,
    );
    this.evidence = new KycEvidenceService(
      this.config,
      this.evidenceRepo,
      media as any,
      storage,
      collector,
    );
    this.reviewRepository = new KycReviewRepository(this.db, this.evidenceRepo);
    this.review = new KycReviewService(
      this.reviewRepository,
      new DiditReviewTransport(this.config, new DiditArchiveTransport()),
      this.evidence,
      media as any,
      this.config,
    );
    const nativeFetch = global.fetch;
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async (input: any, options?: any) => {
        const url = new URL(
          typeof input === 'string' ? input : (input.url ?? String(input)),
        );
        if (url.origin === 'https://verification.didit.me') {
          if (
            options?.method === 'PATCH' &&
            url.pathname === `/v3/session/${this.sessionId}/update-status/`
          ) {
            if (this.reviewPermissionDenied)
              return new Response('{}', { status: 403 });
            const body = JSON.parse(options.body);
            this.reviewWrites.push({
              operationId: new Headers(options.headers).get('Idempotency-Key')!,
              status: body.new_status,
            });
            this.providerStatus = body.new_status;
            if (this.reviewResponseLost) {
              this.reviewResponseLost = false;
              throw new Error('Synthetic response lost after provider commit');
            }
            return new Response(JSON.stringify({ session_id: this.sessionId }));
          }
          if (options?.method === 'POST' && url.pathname === '/v3/session/')
            return new Response(
              JSON.stringify({
                ...this.decision(),
                session_token: 'synthetic-sdk-token',
                url: 'https://verify.didit.me/session/synthetic',
              }),
            );
          if (url.pathname === `/v3/session/${this.sessionId}/decision/`)
            return new Response(JSON.stringify(this.decision()));
          throw new Error('Unexpected synthetic Didit request');
        }
        if (url.hostname !== '127.0.0.1')
          throw new Error('E2E_EXTERNAL_FETCH_BLOCKED');
        return nativeFetch(input, options);
      });
  }
  decision() {
    return {
      session_id: this.sessionId,
      workflow_id: this.config.getOrThrow<string>('DIDIT_WORKFLOW_ID'),
      vendor_data: this.passenger,
      status: this.providerStatus,
      id_verifications: [
        {
          front_image: 'https://media.didit.test/front',
          back_image: 'https://media.didit.test/back',
        },
      ],
      liveness_checks: [{ reference_image: 'https://media.didit.test/selfie' }],
    };
  }
  async user(role: string, phone: string) {
    const row = await this.db
      .getRepository(User)
      .save({ role: role as any, phone, firstName: 'Jean', lastName: 'Test' });
    return row.id;
  }
  async resetBudget() {
    await this.db.query(
      `UPDATE sms_runtime SET "nextSendAt"=now()-interval '1 second',used=0`,
    );
  }
  async stop() {
    await this.delivery?.onModuleDestroy();
    await this.cluster.stop();
  }
}
