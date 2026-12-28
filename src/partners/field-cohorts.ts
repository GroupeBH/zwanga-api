import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Injectable,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { DataSource } from 'typeorm';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { PartnersService } from './partners.service';
import {
  fieldMonth,
  fieldPeriod,
  shiftFieldMonth,
} from './field-performance-period';

class ConversionQuery {
  @Matches(/^20\d\d-(0[1-9]|1[0-2])$/) period: string;
}
class Goal extends ConversionQuery {
  @IsOptional() @IsUUID() agentId?: string;
  @IsInt() @Min(1) @Max(1000000) goal: number;
}
class ChangeRole {
  @IsIn(['FIELD_AGENT', 'FIELD_SUPERVISOR']) role:
    'FIELD_AGENT' | 'FIELD_SUPERVISOR';
}
type Actor = { user: { userId: string } };

type FieldAssignment = {
  agent: string;
  role: ChangeRole['role'];
  zones: string[];
};
type AssignmentHistoryRow = FieldAssignment & {
  name: string;
  status: string;
  since: Date;
  until: Date | null;
  baseline: boolean;
};
type CohortRow = FieldAssignment & {
  day: string;
  recruited: number;
  drivers: number;
  submitted: number;
  approved: number;
  ready: number;
  converted: number;
  hours: number | null;
  eligible7: number;
  eligible30: number;
  active7: number;
  active30: number;
};

// Cohort date = first observed referral attribution, not account registration.
// A simultaneous assignment in two teams is ambiguous. Never count it twice or
// select a winning team based on which tenant is currently querying.
export const conversionSql = `
WITH candidates AS (
  SELECT p."userId",p."referredByUserId" AS agent,p."referredAt" AS at,
    h.role,h.zones,h."organizationId"
  FROM field_assignment_history h
  JOIN referral_profiles p ON p."referredByUserId"=h."userId"
    AND p."referredAt">=timezone('UTC',h."observedAt")
    AND (h."endedAt" IS NULL OR p."referredAt"<timezone('UTC',h."endedAt"))
  WHERE h."organizationId"=$1 AND h.status='ACTIVE'
    AND ($2::uuid IS NULL OR h."userId"=$2)
    AND p."referredAt">=$3::timestamp AND p."referredAt"<$4::timestamp
    AND p."userId"<>p."referredByUserId"
    AND NOT EXISTS (SELECT 1 FROM field_assignment_history other WHERE other."userId"=h."userId"
      AND other."organizationId"<>h."organizationId" AND other.status='ACTIVE'
      AND p."referredAt">=timezone('UTC',other."observedAt")
      AND (other."endedAt" IS NULL OR p."referredAt"<timezone('UTC',other."endedAt")))
), progress AS (
  SELECT c.agent,c.role,c.zones,c.at,u.role='driver' AS driver,
    k.status IS NOT NULL AND NOT (k.provider='didit' AND k.status='pending' AND
      regexp_replace(lower(trim(coalesce(k."diditSessionStatus",''))),'[[:space:]_-]+',' ','g')='not started') AS submitted,
    k.status='approved' AS approved,
    u.role='driver' AND u."isActive" AND u.status NOT IN ('suspended','inactive') AND k.status='approved'
      AND EXISTS(SELECT 1 FROM vehicles v WHERE v."ownerId"=u.id AND v."isActive") AS ready,
    t.first>=c.at AS converted, t.first-c.at AS delay,
    t.d7,t.d30
  FROM candidates c JOIN users u ON u.id=c."userId" AND u.role IN ('passenger','driver')
  LEFT JOIN LATERAL (SELECT status,provider,"diditSessionStatus" FROM kyc_documents WHERE "userId"=u.id ORDER BY "createdAt" DESC,id DESC LIMIT 1) k ON true
  CROSS JOIN LATERAL (SELECT min("completedAt") AS first,
    bool_or("completedAt">=c.at+interval '7 days' AND "completedAt"<c.at+interval '14 days') AS d7,
    bool_or("completedAt">=c.at+interval '30 days' AND "completedAt"<c.at+interval '37 days') AS d30
    FROM trips WHERE "driverId"=u.id AND status='completed') t
)
SELECT agent,role,zones,to_char(at+interval '1 hour','YYYY-MM-DD') AS day,
  count(*)::int AS recruited,count(*) FILTER (WHERE driver)::int AS drivers,
  count(*) FILTER (WHERE submitted)::int AS submitted, count(*) FILTER (WHERE approved)::int AS approved,
  count(*) FILTER (WHERE ready)::int AS ready, count(*) FILTER (WHERE converted)::int AS converted,
  round(sum(extract(epoch from delay)/3600) FILTER (WHERE converted),2)::float8 AS hours,
  count(*) FILTER (WHERE at+interval '14 days'<=$5::timestamp)::int AS eligible7,
  count(*) FILTER (WHERE at+interval '37 days'<=$5::timestamp)::int AS eligible30,
  count(*) FILTER (WHERE at+interval '14 days'<=$5::timestamp AND d7)::int AS active7,
  count(*) FILTER (WHERE at+interval '37 days'<=$5::timestamp AND d30)::int AS active30
FROM progress GROUP BY agent,role,zones,day ORDER BY day DESC,agent`;

@Injectable()
export class FieldCohorts {
  constructor(
    private readonly db: DataSource,
    private readonly partners: PartnersService,
  ) {}

  async report(id: string, period: string, requester?: string) {
    const now = new Date();
    const range = fieldPeriod(period, now);
    const previous = shiftFieldMonth(period, -1);
    const start =
      period === '2000-01' ? range.start : fieldPeriod(previous, now).start;
    const member = requester
      ? await this.partners.fieldMember(requester, id)
      : null;
    const agent = member?.role === 'FIELD_AGENT' ? requester : null;
    return this.db.transaction('REPEATABLE READ', async (manager) => {
      await manager.query(
        "SELECT set_config('statement_timeout','6000ms',true)",
      );
      // Recheck rights in the same snapshot as the data, including demotions.
      const [scope] = await manager.query<{ status: string }[]>(
        `SELECT o.status FROM partner_organizations o WHERE id=$1
        AND "partnerTypes" @> '[{"type":"FIELD_MARKETING"}]'
        AND ($2::uuid IS NULL OR (
          o."partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]' AND
          EXISTS (SELECT 1 FROM partner_members m WHERE m."organizationId"=o.id
            AND m."userId"=$2 AND m.status='ACTIVE' AND m.role=$3)))`,
        [id, requester ?? null, member?.role ?? null],
      );
      if (!scope) throw new ForbiddenException('Accès terrain refusé.');
      const history = await manager.query<AssignmentHistoryRow[]>(
        `SELECT h."userId" AS agent,trim(concat_ws(' ',u."firstName",u."lastName")) AS name,
        h.role,h.status,h.zones,h."observedAt" AS since,h."endedAt" AS until,h.baseline
        FROM field_assignment_history h JOIN users u ON u.id=h."userId"
        WHERE h."organizationId"=$1 AND ($2::uuid IS NULL OR h."userId"=$2)
          AND (h."endedAt" IS NULL OR h."endedAt">=$3::timestamptz)
          AND (h."observedAt"<$4::timestamptz OR h."endedAt" IS NULL)
        ORDER BY h."observedAt" DESC,h.id DESC`,
        [id, agent, start, range.cutoff],
      );
      const goals = await manager.query<
        { period: string; agent: string | null; goal: number }[]
      >(
        `SELECT period,"agentId" AS agent,goal FROM field_conversion_goals
        WHERE "organizationId"=$1 AND period IN ($3,$4) AND ($2::uuid IS NULL OR "agentId"=$2)`,
        [id, agent, period, previous],
      );
      const items = await manager.query<CohortRow[]>(conversionSql, [
        id,
        agent,
        start,
        range.cutoff,
        now.toISOString(),
      ]);
      return {
        period,
        previous,
        history,
        goals,
        items,
        own: Boolean(agent),
        generatedAt: now.toISOString(),
      };
    });
  }

  async goal(actor: string, id: string, dto: Goal) {
    if (dto.period < fieldMonth())
      throw new BadRequestException('Mois clôturé.');
    return this.db.transaction(async (manager) => {
      const [target] = await manager.query<{ id: string }[]>(
        `SELECT id FROM partner_organizations o WHERE o.id=$1 AND status='ACTIVE'
        AND "partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM partner_members m WHERE m."organizationId"=$1 AND
            m."userId"=$2 AND m.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') AND m.status='ACTIVE' FOR SHARE))
        FOR SHARE`,
        [id, dto.agentId ?? null],
      );
      if (!target || dto.agentId === actor)
        throw new ForbiddenException('Objectif non autorisé.');
      const key = dto.agentId
        ? '("organizationId",period,"agentId") WHERE "agentId" IS NOT NULL'
        : '("organizationId",period) WHERE "agentId" IS NULL';
      await manager.query(
        `INSERT INTO field_conversion_goals("organizationId","agentId",period,goal,"setBy")
        VALUES($1,$2,$3,$4,$5) ON CONFLICT ${key} DO UPDATE
        SET goal=EXCLUDED.goal,"setBy"=EXCLUDED."setBy","setAt"=now()`,
        [id, dto.agentId ?? null, dto.period, dto.goal, actor],
      );
      return { goal: dto.goal };
    });
  }

  async changeRole(id: string, user: string, dto: ChangeRole) {
    const [rows] = await this.db.query<[ChangeRole[], number]>(
      `UPDATE partner_members m SET role=$3 FROM partner_organizations o
      WHERE m."organizationId"=$1 AND m."userId"=$2 AND m.status='ACTIVE'
        AND m.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') AND o.id=m."organizationId"
        AND o.status='ACTIVE' AND o."partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'
      RETURNING m.role`,
      [id, user, dto.role],
    );
    if (!rows.length) throw new ConflictException('Vérifiez l’affectation.');
    return rows[0];
  }
}

@Auth()
@Controller('partners/organizations/:id/field/cohorts')
export class MemberCohortsController {
  constructor(private readonly service: FieldCohorts) {}
  @Get()
  @SensitiveThrottle(30, 60000)
  @Header('Cache-Control', 'private, no-store')
  read(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() dto: ConversionQuery,
  ) {
    return this.service.report(id, dto.period, req.user.userId);
  }
}

@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER)
@Controller('partners/admin/organizations/:id/field/cohorts')
export class AdminCohortsController {
  constructor(private readonly service: FieldCohorts) {}
  @Get()
  @SensitiveThrottle(30, 60000)
  @Header('Cache-Control', 'private, no-store')
  read(@Param('id', ParseUUIDPipe) id: string, @Query() dto: ConversionQuery) {
    return this.service.report(id, dto.period);
  }
  @Put('goal')
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  save(
    @Request() req: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: Goal,
  ) {
    return this.service.goal(req.user.userId, id, dto);
  }
  @Put('role/:userId')
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  role(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) user: string,
    @Body() dto: ChangeRole,
  ) {
    return this.service.changeRole(id, user, dto);
  }
}
