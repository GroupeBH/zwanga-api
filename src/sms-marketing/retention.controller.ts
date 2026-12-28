import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Request,
  UseFilters,
} from '@nestjs/common';
import { Type, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { createHash } from 'node:crypto';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '../users/entities/user.entity';
import { AppVersionDto } from '../app-updates/app-update.dto';
import { managerCampaignFilter } from './sms.manager';
import { SmsRepository } from './sms.repository';
import { SmsMarketingConfig } from './sms.config';
import { SmsHttpErrors } from './sms.http-errors';
import { smsError } from './sms.policy';
import {
  consentSql,
  phoneProof,
  retentionCtes,
  retentionRules,
} from './retention.policy';

type Actor = { user: { userId: string } };
type Preferences = {
  verified: boolean;
  excluded: boolean;
  sms: boolean;
  whatsapp: boolean;
  versions: Record<string, number>;
};
type Summary = {
  installations: number;
  accounts: number;
  recent: number;
  items: { evidence: { event: string; at: string }[] }[];
};

class Contact extends AppVersionDto {
  @IsUUID('4') id: string;
  @IsIn(['production', 'development', 'staging']) environment: string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) sequence: number;
}
class Choice {
  @IsIn(['sms', 'whatsapp']) channel: 'sms' | 'whatsapp';
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  accepted: boolean;
  @IsInt() @Min(0) version: number;
}
class Filters {
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @IsOptional() @Type(() => Number) @IsIn([50, 500]) limit?: number;
  @IsOptional() @IsIn(['driver', 'passenger']) role?: string;
  @IsOptional() @IsIn(['ios', 'android']) platform?: string;
  @IsOptional() @Matches(/^[0-9.]{1,32}$/) version?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  from?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  to?: string;
  @IsOptional()
  @IsIn(['active', 'inactive', 'invalid', 'probable', 'returned'])
  state?: string;
}

@Controller('mobile/retention')
@UseFilters(SmsHttpErrors)
export class RetentionPreferencesController {
  constructor(
    private readonly repo: SmsRepository,
    private readonly config: SmsMarketingConfig,
  ) {}

  @Auth()
  @Get('preferences')
  preferences(@Request() actor: Actor) {
    retentionRules(this.config);
    return this.repo.transaction(async (m) => {
      const [row] = await m.query<Preferences[]>(
        `SELECT u."isPhoneVerified" AS verified,
        EXISTS (SELECT 1 FROM sms_opt_outs o WHERE o.phone=zwanga_canonical_phone(u.phone) AND o."removedAt" IS NULL) AS excluded,
        ${consentSql('sms')} AS sms,${consentSql('whatsapp')} AS whatsapp,
        coalesce((SELECT jsonb_object_agg(channel,version) FROM retention_choices WHERE "userId"=u.id),'{}') AS versions
        FROM users u WHERE id=$1 AND "deletedAt" IS NULL`,
        [actor.user.userId],
      );
      if (!row) smsError('RETENTION_USER', 'Compte indisponible.', 403);
      return row;
    });
  }
  @Auth()
  @Put('preferences')
  @SensitiveThrottle(15, 60000)
  async choice(@Request() actor: Actor, @Body() dto: Choice) {
    retentionRules(this.config);
    await this.repo.transaction(async (m) => {
      const [result] = await m.query<{ version: number }[]>(
        `WITH saved AS (
        INSERT INTO retention_choices ("userId",channel,accepted,"phoneProof")
        SELECT u.id,$2,$3,coalesce(${phoneProof('u.phone')},'\\x'::bytea)
        FROM users u WHERE u.id=$1 AND u."deletedAt" IS NULL AND
          (NOT $3::boolean OR (u."isPhoneVerified" AND zwanga_canonical_phone(u.phone) IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM sms_opt_outs o WHERE o.phone=zwanga_canonical_phone(u.phone) AND o."removedAt" IS NULL)))
          AND ($4=0 OR EXISTS(SELECT 1 FROM retention_choices rc WHERE rc."userId"=$1 AND rc.channel=$2))
        ON CONFLICT ("userId",channel) DO UPDATE SET accepted=excluded.accepted,version=retention_choices.version+1,
          "changedAt"=now(),"phoneProof"=excluded."phoneProof" WHERE retention_choices.version=$4
        RETURNING "userId",channel,accepted,version,"changedAt")
        INSERT INTO retention_choice_history ("userId",channel,accepted,version,"changedAt") SELECT * FROM saved RETURNING version`,
        [actor.user.userId, dto.channel, dto.accepted, dto.version],
      );
      if (!result)
        smsError('RETENTION_STALE', 'Actualisez votre préférence.', 409);
    });
    return this.preferences(actor);
  }

  @Auth()
  @Put('contact')
  @SensitiveThrottle(10, 60000)
  contact(
    @Request() actor: Actor,
    @Headers('x-installation-secret') secret: string,
    @Body() dto: Contact,
  ) {
    return this.record(actor.user.userId, secret, dto);
  }
  @Public()
  @Put('anonymous')
  @SensitiveThrottle(10, 60000)
  anonymous(
    @Headers('x-installation-secret') secret: string,
    @Body() dto: Contact,
  ) {
    return this.record(null, secret, dto);
  }
  private record(user: string | null, secret: string, d: Contact) {
    retentionRules(this.config);
    if (!secret || !/^[a-zA-Z0-9_-]{64,128}$/.test(secret))
      smsError('RETENTION_ID', 'Installation non reconnue.', 403);
    return this.repo.transaction(async (m) => {
      // Reuse proof, ID and ordering already used for mobile linking. Never change push preferences.
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        'installation:' + d.id,
      ]);
      const [row] = await m.query<{ id: string }[]>(
        `INSERT INTO app_update_installations AS i
        (id,"secretHash",platform,version,build,"mobileMetadata","userId","linkSequence","linkedAt","firstLinkedAt")
        VALUES ($1,$2,$3,$4,$5,jsonb_build_object('environment',$6::text),$7,$8,
          CASE WHEN $7::uuid IS NOT NULL THEN now() END,CASE WHEN $7::uuid IS NOT NULL THEN now() END)
        ON CONFLICT (id) DO UPDATE SET "userId"=$7,"linkSequence"=$8,"updatedAt"=now(),
          platform=$3,version=$4,build=$5,"mobileMetadata"=i."mobileMetadata" || excluded."mobileMetadata",
          "linkedAt"=CASE WHEN i."userId" IS DISTINCT FROM $7 THEN excluded."linkedAt" ELSE i."linkedAt" END,
          "firstLinkedAt"=COALESCE(i."firstLinkedAt",excluded."firstLinkedAt")
        WHERE i."secretHash"=$2 AND i."linkSequence"<$8 AND NOT i."mobileMetadata" ? 'deletedAt'
        RETURNING id`,
        [
          d.id,
          createHash('sha256').update(secret).digest('hex'),
          d.platform,
          d.version,
          d.build,
          d.environment,
          user,
          d.sequence,
        ],
      );
      if (row)
        await m.query(
          `INSERT INTO mobile_installation_days ("installationId",day,platform,version)
        VALUES ($1,(now() AT TIME ZONE 'UTC')::date,$2,$3) ON CONFLICT ("installationId",day)
        DO UPDATE SET version=excluded.version,platform=excluded.platform`,
          [d.id, d.platform, d.version],
        );
      return { changed: !!row };
    });
  }
}

@Controller('admin/sms-marketing/retention')
@Auth()
@Roles(UserRole.ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER)
@UseFilters(SmsHttpErrors)
export class RetentionController {
  constructor(
    private readonly repo: SmsRepository,
    private readonly config: SmsMarketingConfig,
  ) {}
  @Get()
  @SensitiveThrottle(40, 60000)
  list(@Request() actor: Actor, @Query() q: Filters) {
    const rules = retentionRules(this.config);
    if (q.from && q.to && q.from > q.to)
      smsError('RETENTION_DATES', 'Dates invalides.');
    return this.repo.transaction(async (m) => {
      await this.repo.actor(m, actor.user.userId, 'sms.read');
      const [result] = await m.query<Summary[]>(
        `WITH ${retentionCtes(this.config)}, details AS (
        SELECT o.id,o."userId",o.platform,o.version,o."updatedAt" AS last_seen,o."createdAt",o."tokenRefreshedAt",
        o."retentionSignals" AS evidence,o."invalidSince",o."returnedAt",u.role,l.active_count,l.blocked,
        l.last_send,l.attempts,${consentSql('sms')} AS sms,${consentSql('whatsapp')} AS whatsapp,
        EXISTS (SELECT 1 FROM sms_opt_outs opt WHERE opt.phone=zwanga_canonical_phone(u.phone) AND opt."removedAt" IS NULL) AS excluded,
        CASE WHEN l.segment='probable' AND o."invalidSince" IS NOT NULL THEN 'probable'
             WHEN o."invalidSince" IS NOT NULL THEN 'invalid'
             WHEN o."updatedAt"<now()-interval '${rules.days} days' THEN 'inactive'
             WHEN o."returnedAt">now()-interval '${rules.days} days' THEN 'returned' ELSE 'active' END state,
        l.segment AS account
        FROM observations o JOIN lifecycle l USING ("userId") JOIN users u ON u.id=o."userId"
        WHERE u."deletedAt" IS NULL AND u.role IN ('driver','passenger')
        AND ($1::text IS NULL OR u.role::text=$1) AND ($2::text IS NULL OR o.platform=$2)
        AND ($3::text IS NULL OR o.version=$3)
        AND ($4::date IS NULL OR o."updatedAt">=$4::date::timestamp AT TIME ZONE 'Africa/Kinshasa')
        AND ($5::date IS NULL OR o."updatedAt"<($5::date+1)::timestamp AT TIME ZONE 'Africa/Kinshasa')
      ), filtered AS MATERIALIZED (SELECT * FROM details WHERE $6::text IS NULL OR state=$6),
      rows AS (SELECT * FROM filtered ORDER BY coalesce("invalidSince",last_seen) DESC,id LIMIT $8 OFFSET $7)
      SELECT count(*)::int AS installations,count(distinct "userId")::int AS accounts,
        count(*) FILTER(WHERE "invalidSince">now()-interval '24 hours')::int AS recent,
        coalesce((SELECT jsonb_agg(to_jsonb(r)-'id'-'userId') FROM rows r),'[]') AS items FROM filtered`,
        [
          q.role ?? null,
          q.platform ?? null,
          q.version ?? null,
          q.from ?? null,
          q.to ?? null,
          q.state ?? null,
          (q.page - 1) * (q.limit ?? 50),
          q.limit ?? 50,
        ],
      );
      return { ...result, rules };
    });
  }
  @Get('campaign/:id')
  report(@Request() actor: Actor, @Param('id', ParseUUIDPipe) id: string) {
    retentionRules(this.config);
    return this.repo.transaction(async (m) => {
      const reader = (await this.repo.actor(
        m,
        actor.user.userId,
        'sms.read',
      )) as { role: string };
      const [result] = await m.query<{ submitted: number; observed: number }[]>(
        `SELECT count(*)::int AS submitted,count(*) FILTER(WHERE EXISTS(
        SELECT 1 FROM app_update_installations i JOIN mobile_installation_days d ON i.id=d."installationId"
        WHERE i."userId"=r."userId" AND i."linkedAt" <= r."sentAt" AND i."mobileMetadata"->>'environment'='production'
          AND d.day>(r."sentAt" AT TIME ZONE 'UTC')::date
          AND d.day<=(r."sentAt" AT TIME ZONE 'UTC')::date+7))::int AS observed
        FROM sms_campaign_recipients r JOIN sms_campaigns c ON c.id=r."campaignId"
        WHERE c.id=$1 AND c.kind='admin' ${managerCampaignFilter(reader.role)} AND c.audience->>'retention' IS NOT NULL AND r."sentAt" IS NOT NULL`,
        [id],
      );
      return result;
    });
  }
}
