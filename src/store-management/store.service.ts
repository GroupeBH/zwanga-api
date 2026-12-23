import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Brackets } from 'typeorm';
import { CacheService } from '../common/services/cache.service';
import { StoreConfig } from './store.config';
import { StoreRepository } from './store.repository';
import { StoreMetric, StoreRecord, StoreSyncJob } from './store.entities';
import {
  StoreMetricsDto,
  StorePageDto,
  StoreRangeDto,
  StoreRecordsDto,
  StoreSyncDto,
  storeRange,
} from './store.dto';
import {
  day,
  STORE_PLATFORMS,
  StoreJobTask,
  StorePlatform,
} from './store.types';
import {
  DOWNLOAD_METRICS,
  DownloadDay,
  downloadSummary,
  StoreDownloads,
} from './store-downloads';
import { storePermissions } from './store.permissions';
import { METRIC_CATALOG } from './store.reports';
import { STORE_DATA_TASKS, storeSourceDiagnostics } from './store-diagnostics';
import { GOOGLE_SLOW_START_RATE } from './google-vitals-dimensions';
import { StoreGrowth, storeGrowth } from './store-growth';
import { storeImportAlerts } from './store-import-status';
import {
  StoreIntegration,
  StoreReviewWorkflow,
} from './store-operations.entities';

@Injectable()
export class StoreService {
  constructor(
    private readonly config: StoreConfig,
    private readonly repository: StoreRepository,
    private readonly cache: CacheService,
  ) {}
  status(
    role: unknown,
    permissions: readonly string[] = storePermissions(role),
  ) {
    return {
      enabled: this.config.enabled,
      scheduled: this.config.scheduled,
      executor: this.config.importsOnBullMQ ? 'bullmq' : 'api_cron',
      permissions,
      features: {
        reviewReplies:
          this.config.enabled &&
          this.config.value('STORE_REVIEW_REPLIES_ENABLED') === 'true',
        googleTemporaryEdits:
          this.config.enabled &&
          this.config.value('STORE_GOOGLE_TEMPORARY_EDITS_ENABLED') === 'true',
        mobileOperations:
          this.config.value('MOBILE_OPERATIONS_ENABLED') === 'true',
        mobileCampaigns:
          this.config.value('MOBILE_OPERATIONS_ENABLED') === 'true' &&
          this.config.value('MOBILE_CAMPAIGNS_ENABLED') === 'true',
      },
      platforms: STORE_PLATFORMS.map((platform) => ({
        platform,
        appId: this.config.appId(platform) || null,
        configured: this.config.missing(platform).length === 0,
        missingVariables: this.config.missing(platform),
        authMode:
          platform === 'apple'
            ? 'apple_team_key'
            : ['aws_wif', 'adc', 'service_account'].includes(
                  this.config.value('STORE_GOOGLE_AUTH_MODE') ||
                    'service_account',
                )
              ? this.config.value('STORE_GOOGLE_AUTH_MODE') || 'service_account'
              : 'invalid',
      })),
    };
  }
  async diagnostics() {
    this.config.assertEnabled();
    const settings = await this.repository.db.getRepository(StoreIntegration).find();
    const platforms = await Promise.all(STORE_PLATFORMS.map(async (platform) => {
      const jobs = await this.repository.db.getRepository(StoreSyncJob)
        .createQueryBuilder('j')
        .select(['j.id', 'j.task', 'j.state', 'j.processed', 'j.errorCode', 'j.createdAt', 'j.completedAt'])
        .where('j.platform = :platform AND j.appId = :appId', { platform, appId: this.config.appId(platform) })
        .andWhere('j.task IN (:...tasks)', { tasks: [...STORE_DATA_TASKS, 'connection'] })
        .distinctOn(['j.task'])
        .orderBy('j.task', 'ASC')
        .addOrderBy('j.createdAt', 'DESC')
        .addOrderBy('j.id', 'DESC')
        .getMany();
      const setting = settings.find((s) => s.platform === platform);
      const check = jobs.find(j => j.task === 'connection');
      // Integration settings are keyed by platform, while credentials may now
      // identify another app. Only trust a completed check for THIS app.
      const matches = check?.completedAt && setting?.checkedAt && check.completedAt >= setting.checkedAt;
      const evidence = setting && { ...setting,
        checkedAt: matches ? setting.checkedAt : null,
        capabilities: matches ? setting.capabilities : null,
        errorCode: matches ? setting.errorCode : null,
      };
      return storeSourceDiagnostics(this.config, platform, evidence, jobs);
    }));
    return { generatedAt: new Date().toISOString(), scheduled: this.config.scheduled, platforms };
  }
  private scope(alias: string, platform?: StorePlatform) {
    return new Brackets((q) => {
      for (const p of platform ? [platform] : STORE_PLATFORMS)
        q.orWhere(`${alias}.platform = :${p} AND ${alias}.appId = :${p}App`, {
          [p]: p,
          [`${p}App`]: this.config.appId(p),
        });
    });
  }
  async records(query: StoreRecordsDto) {
    this.config.assertEnabled();
    const qb = this.repository.db
      .getRepository(StoreRecord)
      .createQueryBuilder('record')
      .where(this.scope('record', query.platform));
    if (query.kind) qb.andWhere('record.kind = :kind', { kind: query.kind });
    if (query.category)
      qb.andWhere("record.content->>'category'=:category", {
        category: query.category,
      });
    // Partition markers are internal import checkpoints, not downloadable reports.
    qb.andWhere("record.externalId NOT LIKE 'partition:%'");
    if (query.rating)
      qb.andWhere(
        "record.kind='review' AND record.content->>'rating' = :rating",
        { rating: String(query.rating) },
      );
    if (query.search)
      qb.andWhere(
        "(record.content->>'text' ILIKE :search OR record.content->>'title' ILIKE :search)",
        { search: `%${query.search.replace(/[\\%_]/g, '\\$&')}%` },
      );
    if (query.country)
      qb.andWhere(
        "COALESCE(record.content->>'territory',record.content->>'country')=:country",
        { country: query.country },
      );
    if (query.version)
      qb.andWhere(
        "COALESCE(record.content->>'version',record.content->>'versionString')=:version",
        { version: query.version },
      );
    if (query.responded)
      qb.andWhere(
        `NULLIF(record.content->>'response','') IS ${query.responded === 'yes' ? 'NOT ' : ''}NULL`,
      );
    if (query.status)
      qb.leftJoin(
        StoreReviewWorkflow,
        'workflow',
        'workflow.recordId=record.id',
      ).andWhere("COALESCE(workflow.status,'new')=:status", {
        status: query.status,
      });
    if (query.from || query.to) {
      const range = storeRange(query, 366);
      qb.andWhere(
        "substring(record.content->>'modifiedAt',1,10) BETWEEN :from AND :to",
        range,
      );
    }
    const [items, total] = await qb
      .orderBy('record.syncedAt', 'DESC')
      .addOrderBy('record.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
    return { items, total, page: query.page, limit: query.limit };
  }
  async history(query: StorePageDto) {
    this.config.assertEnabled();
    const [items, total] = await this.repository.db
      .getRepository(StoreSyncJob)
      .createQueryBuilder('job')
      .where(this.scope('job', query.platform))
      .orderBy('job.createdAt', 'DESC')
      .addOrderBy('job.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
    return { items: await this.repository.withExecution(items), total, page: query.page, limit: query.limit };
  }
  async job(id: string) {
    this.config.assertEnabled();
    const row = await this.repository.db
      .getRepository(StoreSyncJob)
      .createQueryBuilder('j')
      .where('j.id=:id', { id })
      .andWhere(this.scope('j'))
      .getOne();
    if (!row) throw new NotFoundException('Synchronisation introuvable.');
    return (await this.repository.withExecution([row]))[0];
  }
  async sync(actorId: string, platform: StorePlatform, dto: StoreSyncDto) {
    if (
      dto.country ||
      dto.version ||
      (dto.platform && dto.platform !== platform)
    )
      throw new BadRequestException(
        'Les imports concernent toutes les dimensions de la plateforme choisie.',
      );
    const range = storeRange(dto);
    return this.enqueue(actorId, platform, dto.task, dto.requestId, range);
  }
  private async enqueue(
    actorId: string,
    platform: StorePlatform,
    task: StoreJobTask,
    requestId: string,
    input: StoreSyncJob['input'],
  ) {
    const appId = this.config.assertReady(platform);
    const blocker = this.config.taskBlocker(platform, task);
    if (blocker) {
      throw new BadRequestException({
        code: blocker.code,
        message: blocker.code === 'GOOGLE_REPORTS_BUCKET_NOT_CONFIGURED'
          ? 'Le bucket des rapports Google doit être configuré avant cet import.'
          : 'La lecture des versions Google doit être autorisée sur le serveur avant cet import.',
      });
    }
    if (
      !(
        await this.repository.db
          .getRepository(StoreIntegration)
          .findOneBy({ platform })
      )?.enabled
    )
      throw new BadRequestException('Intégration désactivée.');
    return this.repository.enqueue({
      platform,
      appId,
      task,
      lane:
        task === 'reply'
          ? 'reviews'
          : task === 'analytics_request'
            ? 'reports'
            : task,
      actorId,
      input,
      requestKey: `manual:${actorId}:${requestId}`,
    });
  }
  async retry(actorId: string, id: string, requestId: string) {
    this.config.assertEnabled();
    const job = await this.repository.db
      .getRepository(StoreSyncJob)
      .createQueryBuilder('job')
      .where('job.id = :id', { id })
      .andWhere(this.scope('job'))
      .getOne();
    if (!job) throw new NotFoundException('Synchronisation introuvable.');
    if (job.task === 'reply' || job.task === 'analytics_request')
      throw new BadRequestException(
        'Vérifiez le résultat externe avant de soumettre une nouvelle opération ; aucune relance automatique des écritures.',
      );
    if (!['failed', 'unavailable', 'unknown'].includes(job.state))
      throw new BadRequestException(
        'Cette synchronisation ne nécessite pas de relance.',
      );
    return this.enqueue(actorId, job.platform, job.task, requestId, job.input);
  }
  requestAnalytics(actorId: string, requestId: string, accessType: 'ONGOING' | 'ONE_TIME_SNAPSHOT' = 'ONGOING') {
    return this.enqueue(actorId, 'apple', 'analytics_request', requestId, {
      from: '1970-01-01',
      to: '1970-01-01',
      accessType,
    });
  }
  metricCatalog() {
    return METRIC_CATALOG;
  }
  async metrics(query: StoreMetricsDto) {
    this.config.assertEnabled();
    const range = storeRange(query, 366);
    const qb = this.repository.db
      .getRepository(StoreMetric)
      .createQueryBuilder('metric')
      .where(this.scope('metric', query.platform))
      .andWhere('metric.date BETWEEN :from AND :to', range);
    if (query.metric)
      qb.andWhere('metric.metric = :metric', { metric: query.metric });
    if (query.country)
      qb.andWhere("metric.dimension::jsonb->>'country'=:country", {
        country: query.country,
      });
    if (query.version)
      qb.andWhere("metric.dimension::jsonb->>'version'=:version", {
        version: query.version,
      });
    const [items, total] = await qb
      .orderBy('metric.date', 'DESC')
      .addOrderBy('metric.id', 'ASC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
    return {
      items: items.map((item) => ({
        ...item,
        definition: METRIC_CATALOG.find((m) => m.id === item.metric),
        availability: 'available',
      })),
      total,
      ...range,
      page: query.page,
      limit: query.limit,
    };
  }

  async downloads(query: StoreRangeDto): Promise<StoreDownloads> {
    this.config.assertEnabled();
    const range = storeRange(query);
    const today = day();
    const revisions = await this.repository.db
      .getRepository(StoreIntegration)
      .find({
        select: { platform: true, updatedAt: true },
        order: { platform: 'ASC' },
      });
    const generation = revisions.map((r) => r.updatedAt.getTime()).join(':');
    const filters = {
      platform: query.platform ?? null,
      country: query.country ?? null,
      version: query.version ?? null,
    };
    const key = `store:downloads:v1:${JSON.stringify([generation, today, this.config.appId('google'), this.config.appId('apple'), range, filters])}`;
    const cached = await this.cache.get<StoreDownloads>(key);
    if (cached) return cached;
    // Only local Store data. The latest day intentionally ignores the selected
    // date range, but respects app/platform/country/version. No provider calls.
    const metrics = await this.repository.db.transaction(
      'REPEATABLE READ',
      async (manager) => {
        await manager.query("SET LOCAL statement_timeout = '5s'");
        const result: StoreDownloads['metrics'] = [];
        for (const definition of DOWNLOAD_METRICS.filter(
          (m) => !query.platform || m.platform === query.platform,
        )) {
          const base = manager
            .getRepository(StoreMetric)
            .createQueryBuilder('m')
            .select('m.date::text', 'date')
            .addSelect('SUM(m.value)::text', 'value')
            .addSelect('MAX(m.importedAt)', 'importedAt')
            .where(
              'm.platform = :platform AND m.appId = :app AND m.metric = :metric',
              {
                platform: definition.platform,
                app: this.config.appId(definition.platform),
                metric: definition.metric,
              },
            )
            .andWhere('m.dataset = :dataset', {
              dataset:
                definition.platform === 'google'
                  ? query.version
                    ? 'installs_app_version'
                    : 'installs'
                  : 'App Store Downloads',
            })
            .andWhere('m.date <= :today', { today })
            .groupBy('m.date');
          if (query.country)
            base.andWhere("m.dimension::jsonb->>'country' = :country", {
              country: query.country,
            });
          if (query.version)
            base.andWhere("m.dimension::jsonb->>'version' = :version", {
              version: query.version,
            });
          const latest = await base
            .clone()
            .orderBy('m.date', 'DESC')
            .limit(1)
            .getRawOne<DownloadDay>();
          const rows = await base
            .clone()
            .andWhere('m.date BETWEEN :from AND :to', range)
            // PostgreSQL keeps the exact sum; do not round counts through JS floats.
            .addSelect('SUM(SUM(m.value)) OVER ()::text', 'periodValue')
            .orderBy('m.date', 'ASC')
            .getRawMany<DownloadDay>();
          result.push(downloadSummary(definition, range, latest, rows));
        }
        return result;
      },
    );
    const result: StoreDownloads = {
      ...range,
      generatedAt: new Date().toISOString(),
      filters,
      latestScope: 'all_imported_dates_with_selected_dimensions',
      comparableAcrossStores: false,
      metrics,
    };
    await this.cache.set(key, result, 120);
    return result;
  }

  /** Vue croissance : chiffres utiles par store, comparés à la période précédente. */
  async growth(query: StoreRangeDto): Promise<StoreGrowth> {
    this.config.assertEnabled();
    const range = storeRange(query);
    const appIds = {
      google: this.config.appId('google'),
      apple: this.config.appId('apple'),
    };
    const revisions = await this.repository.db
      .getRepository(StoreIntegration)
      .find({
        select: { platform: true, updatedAt: true },
        order: { platform: 'ASC' },
      });
    const generation = revisions.map((r) => r.updatedAt.getTime()).join(':');
    const key = `store:growth:v1:${JSON.stringify([generation, day(), appIds, range])}`;
    const cached = await this.cache.get<StoreGrowth>(key);
    if (cached) return cached;
    const result = await this.repository.db.transaction(
      'REPEATABLE READ',
      async (m) => {
        await m.query("SET LOCAL statement_timeout = '5s'");
        return storeGrowth(m, range, appIds);
      },
    );
    await this.cache.set(key, result, 120);
    return result;
  }

  private latestJobs(platform?: StorePlatform) {
    return this.repository.db
      .getRepository(StoreSyncJob)
      .createQueryBuilder('j')
      .select(['j.id', 'j.platform', 'j.task', 'j.state', 'j.completedAt', 'j.errorCode'])
      .where(this.scope('j', platform))
      .distinctOn(['j.platform', 'j.task'])
      .orderBy('j.platform')
      .addOrderBy('j.task')
      .addOrderBy('j.createdAt', 'DESC')
      .addOrderBy('j.id', 'DESC')
      .getMany();
  }

  async dashboard(query: StoreRangeDto) {
    this.config.assertEnabled();
    // Job transitions, including failures and empty imports, don't change metrics.
    // Read their current state even when the aggregate snapshot is cached.
    const snapshot = await this.dashboardSnapshot(query);
    const latest = await this.latestJobs(query.platform);
    return {
      ...snapshot,
      freshness: latest
        .filter((j) => !['reply', 'analytics_request'].includes(j.task))
        .map(({ platform, task, state, completedAt, errorCode }) => ({
          platform, task, state, completedAt, errorCode,
        })),
    };
  }

  private async dashboardSnapshot(query: StoreRangeDto) {
    const range = storeRange(query);
    const revisions = await this.repository.db
      .getRepository(StoreIntegration)
      .find({
        select: { platform: true, updatedAt: true },
        order: { platform: 'ASC' },
      });
    const generation = revisions.map((r) => r.updatedAt.getTime()).join(':');
    const key = `store:dashboard:v4:${generation}:${this.config.appId('google')}:${this.config.appId('apple')}:${range.from}:${range.to}:${query.platform ?? ''}:${query.country ?? ''}:${query.version ?? ''}`;
    const cached = await this.cache.get<Record<string, unknown>>(key);
    if (cached) return cached;
    const seriesQuery = this.repository.db
      .getRepository(StoreMetric)
      .createQueryBuilder('m')
      .select('m.platform', 'platform')
      .addSelect('m.date', 'date')
      .addSelect('m.metric', 'metric')
      // Daily rates are queried without dimensions; do not aggregate them across days.
      .addSelect('SUM(m.value)::text', 'value')
      .addSelect('MAX(m.importedAt)', 'importedAt')
      .where(this.scope('m', query.platform))
      .andWhere('m.date BETWEEN :from AND :to', range);
    // Alternate Google breakdowns describe the SAME installs. Never add them together.
    seriesQuery.andWhere(
      "(m.platform<>'google' OR m.dataset NOT LIKE 'installs%' OR m.dataset=:installDataset)",
      { installDataset: query.version ? 'installs_app_version' : 'installs' },
    );
    seriesQuery.andWhere(query.version
      ? "(m.platform<>'google' OR m.dataset NOT LIKE '%MetricSet')"
      : "(m.platform<>'google' OR m.dataset NOT LIKE '%MetricSet_by_version')");
    // Google requires COLD/WARM/HOT for this rate. No meaningful global rate
    // can be obtained by summing (or averaging) those overlapping populations.
    // Preserve all dimensions through metrics(); omit from dimensionless charts.
    seriesQuery.andWhere('m.metric <> :dimensionedRate', {
      dimensionedRate: GOOGLE_SLOW_START_RATE,
    });
    if (query.country)
      seriesQuery.andWhere("m.dimension::jsonb->>'country'=:country", {
        country: query.country,
      });
    if (query.version)
      seriesQuery.andWhere("m.dimension::jsonb->>'version'=:version", {
        version: query.version,
      });
    const series = await seriesQuery
      .groupBy('m.platform')
      .addGroupBy('m.date')
      .addGroupBy('m.metric')
      .orderBy('m.date', 'ASC')
      .getRawMany();
    const cohorts = await this.repository.db.transaction(async (manager) => {
      await manager.query("SET LOCAL statement_timeout = '5s'");
      return manager.query(
        `SELECT u."createdAt"::date::text AS date, count(*)::int AS registrations,
        count(*) FILTER (WHERE u.role='driver')::int AS drivers,
        count(*) FILTER (WHERE u.role='passenger')::int AS passengers,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM kyc_documents k WHERE k."userId"=u.id))::int AS "kycSubmitted",
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM kyc_documents k WHERE k."userId"=u.id AND k.status='approved'))::int AS "kycApproved",
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM bookings b WHERE b."passengerId"=u.id AND b.status='completed')
          OR EXISTS (SELECT 1 FROM trips t WHERE t."driverId"=u.id AND t.status='completed'))::int AS "firstTripCompleted"
        FROM users u WHERE u."createdAt">=$1::date AND u."createdAt"<($2::date+interval '1 day')
          AND u.role IN ('passenger','driver') GROUP BY u."createdAt"::date ORDER BY date`,
        [range.from, range.to],
      );
    });
    const reviewStats = await this.repository.db
      .getRepository(StoreRecord)
      .createQueryBuilder('r')
      .select('r.platform', 'platform')
      .addSelect('COUNT(*)::int', 'reviews')
      .addSelect(
        "COUNT(*) FILTER (WHERE NULLIF(r.content->>'response','') IS NULL)::int",
        'unanswered',
      )
      .addSelect(
        "AVG((r.content->>'rating')::numeric)::text",
        'sampleAverageRating',
      )
      .where(this.scope('r', query.platform))
      .andWhere("r.kind='review'")
      .andWhere(
        "substring(r.content->>'modifiedAt',1,10) BETWEEN :from AND :to",
        range,
      )
      .groupBy('r.platform')
      .getRawMany();
    const business = await this.repository.db.transaction(async (m) => {
      await m.query("SET LOCAL statement_timeout='5s'");
      const platforms = await m.query(
        `SELECT COALESCE(c.platform,'unknown') AS platform,count(*)::int AS registrations
        FROM users u LEFT JOIN app_update_clients c ON c."userId"=u.id
        WHERE u."createdAt">=$1::date AND u."createdAt"<$2::date+interval '1 day' AND u.role IN ('passenger','driver')
        GROUP BY COALESCE(c.platform,'unknown')`,
        [range.from, range.to],
      );
      const [activity] = await m.query(
        `SELECT
        (SELECT count(*)::int FROM users WHERE role IN ('passenger','driver') AND "lastLoginAt">=$1::date AND "lastLoginAt"<$2::date+interval '1 day') AS "accountsWithLatestLoginInPeriod",
        (SELECT count(*)::int FROM trips WHERE status='completed' AND "completedAt">=$1::date AND "completedAt"<$2::date+interval '1 day') AS "completedTrips"`,
        [range.from, range.to],
      );
      return {
        platforms,
        ...activity,
        platformDefinition:
          'latest_reported_device_of_registration_cohort_not_signup_attribution',
        activeUsersDefinition: 'latest_login_proxy_not_sessions_or_DAU',
      };
    });
    const totals = cohorts.reduce(
      (s: any, c: any) => ({
        registrations: s.registrations + c.registrations,
        submitted: s.submitted + c.kycSubmitted,
        approved: s.approved + c.kycApproved,
        firstTrip: s.firstTrip + c.firstTripCompleted,
      }),
      { registrations: 0, submitted: 0, approved: 0, firstTrip: 0 },
    );
    const result = {
      ...range,
      generatedAt: new Date().toISOString(),
      series,
      cohorts,
      reviewStats,
      business,
      conversion: {
        kycApprovalPercent: totals.submitted
          ? (totals.approved / totals.submitted) * 100
          : null,
        firstTripPercent: totals.registrations
          ? (totals.firstTrip / totals.registrations) * 100
          : null,
        downloadToRegistrationPercent: null,
        reason:
          'No comparable cross-store denominator or signup attribution; installations are not registrations.',
      },
      definitions: METRIC_CATALOG,
      cohortFilters:
        'registration_dates_only; store country/version/platform filters do not attribute Zwanga registrations',
      comparison: {
        android: 'google.device_installs',
        ios: 'apple.first_time_downloads',
        directlyComparable: false,
      },
      attribution: 'aggregate_only',
      cohortOutcome: 'current_state_of_users_registered_in_period',
      notes: [
        'Les taux de démarrage lent Google restent séparés par type COLD/WARM/HOT dans les données détaillées ; aucun total global ni moyenne artificielle dans les séries.',
        'Les jours absents sont indisponibles, pas des zéros. Des rapports peuvent être incomplets ou soumis à des seuils de confidentialité.',
        'Google : fuseau du rapport (Vitals America/Los_Angeles). Apple : fuseau du rapport. Cohortes Zwanga : UTC.',
        'Pas de suivi individuel du store vers Zwanga, ni de conversion causale. Les cohortes incluent les comptes passagers/conducteurs encore présents en base.',
        'Les avis importés ne représentent pas toutes les notes sans commentaire. Google ne fournit que les avis récemment modifiés.',
      ],
    };
    await this.cache.set(key, result, 120);
    return result;
  }
  async countries(query: StoreMetricsDto) {
    this.config.assertEnabled();
    const range = storeRange(query);
    const qb = this.repository.db
      .getRepository(StoreMetric)
      .createQueryBuilder('m')
      .where(this.scope('m', query.platform))
      .andWhere('m.date BETWEEN :from AND :to', range)
      .andWhere("m.dimension LIKE '{%'")
      .andWhere(
        "(m.platform<>'google' OR m.dataset IN ('installs','store_performance'))",
      )
      .andWhere(
        "m.metric IN ('google.device_installs','google.store_acquisitions','apple.first_time_downloads','apple.redownloads')",
      )
      .select('m.platform', 'platform')
      .addSelect('m.metric', 'metric')
      .addSelect("m.dimension::jsonb->>'country'", 'country')
      .addSelect('SUM(m.value)::text', 'value')
      .groupBy('m.platform')
      .addGroupBy('m.metric')
      .addGroupBy("m.dimension::jsonb->>'country'");
    if (query.metric) qb.andWhere('m.metric=:metric', { metric: query.metric });
    if (query.country)
      qb.andWhere("m.dimension::jsonb->>'country'=:country", {
        country: query.country,
      });
    if (query.version)
      qb.andWhere("m.dimension::jsonb->>'version'=:version", {
        version: query.version,
      });
    const items = await qb
      .orderBy('m.platform')
      .addOrderBy('m.metric')
      .addOrderBy('country')
      .offset((query.page - 1) * query.limit)
      .limit(query.limit + 1)
      .getRawMany();
    return {
      items: items.slice(0, query.limit),
      hasMore: items.length > query.limit,
      ...range,
      definitions: METRIC_CATALOG,
    };
  }

  async alerts() {
    this.config.assertEnabled();
    const jobs = await this.latestJobs();
    const integrations = await this.repository.db.getRepository(StoreIntegration).find();
    const enabled = integrations
      .filter((i) => i.enabled && this.config.appId(i.platform))
      .map((i) => i.platform);
    return {
      items: storeImportAlerts(jobs, enabled),
      delivery: 'admin_dashboard',
      thresholds: 'technical_only',
      generatedAt: new Date().toISOString(),
    };
  }
}
