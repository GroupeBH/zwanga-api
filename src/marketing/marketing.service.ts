import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  managerBudget,
  managerCampaignFilter,
} from '../sms-marketing/sms.manager';
import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';
import { UserRole } from '../users/entities/user.entity';
import {
  BudgetDto,
  PageDto,
  PromotionDto,
  RevisionDto,
  ReviewDto,
} from './marketing.dto';

@Injectable()
export class MarketingService {
  constructor(private readonly db: DataSource) {}
  private write<T>(
    actor: string,
    superOnly: boolean,
    work: (m: EntityManager) => Promise<T>,
  ) {
    return this.db.transaction(async (m) => {
      await m.query(
        "SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='8s'",
      );
      const [user] = await m.query(
        `SELECT role,status,"isActive","passwordChangeRequired" FROM users
        WHERE id=$1 AND "deletedAt" IS NULL FOR SHARE`,
        [actor],
      );
      if (superOnly || user?.role !== UserRole.MARKETING_MANAGER)
        assertActiveSuperAdmin(user);
      else if (
        !user.isActive ||
        user.status !== 'active' ||
        user.passwordChangeRequired !== false
      )
        throw new ForbiddenException('Responsable marketing inactif.');
      return work(m);
    });
  }
  private log(
    m: EntityManager,
    actor: string,
    action: string,
    target: string | null,
    detail: object,
  ) {
    return m.query(
      `INSERT INTO marketing_audit ("actorId",action,"targetId",detail) VALUES ($1,$2,$3,$4)`,
      [actor, action, target, JSON.stringify(detail)],
    );
  }
  budget() {
    return managerBudget(this.db.manager);
  }
  setBudget(actor: string, dto: BudgetDto) {
    return this.write(actor, true, async (m) => {
      const [row] = await m.query(
        `WITH changed AS (
        UPDATE marketing_sms_budget SET "dailyCredits"=$1,revision=revision+1 WHERE id AND revision=$2 RETURNING revision)
        SELECT revision FROM changed`,
        [dto.dailyCredits, dto.revision],
      );
      if (!row)
        throw new ConflictException(
          'Rechargez le budget avant de le modifier.',
        );
      await this.log(m, actor, 'budget.change', null, {
        dailyCredits: dto.dailyCredits,
        revision: row.revision,
      });
      return managerBudget(m);
    });
  }
  promotions(q: PageDto) {
    return this.page('SELECT * FROM marketing_promotions', q);
  }
  propose(actor: string, dto: PromotionDto) {
    const start = Date.parse(dto.startsAt),
      end = Date.parse(dto.endsAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
      throw new BadRequestException('Dates de promotion invalides.');
    return this.write(actor, false, async (m) => {
      const values = [
        dto.requestId,
        dto.code,
        dto.title.trim(),
        dto.discountPercent,
        new Date(start),
        new Date(end),
        dto.maxUses,
        actor,
      ];
      const [created] = await m.query(
        `INSERT INTO marketing_promotions
        (id,code,title,"discountPercent","startsAt","endsAt","maxUses","createdBy")
        SELECT $1,$2,$3,$4,$5,$6,$7,$8 WHERE $6::timestamptz>now() ON CONFLICT DO NOTHING RETURNING *`,
        values,
      );
      if (!created) {
        const [same] = await m.query(
          `SELECT * FROM marketing_promotions WHERE id=$1 AND code=$2 AND title=$3
          AND "discountPercent"=$4 AND "startsAt"=$5 AND "endsAt"=$6 AND "maxUses"=$7 AND "createdBy"=$8`,
          values,
        );
        if (same) return same;
        throw new ConflictException(
          'Code ou identifiant déjà utilisé, ou promotion expirée.',
        );
      }
      await this.log(m, actor, 'promotion.proposed', created.id, {
        code: created.code,
      });
      return created;
    });
  }
  review(actor: string, id: string, dto: ReviewDto) {
    return this.write(actor, true, async (m) => {
      const [result] = await m.query(
        `WITH changed AS (UPDATE marketing_promotions SET state=$3,"reviewedAt"=now(),
        "reviewedBy"=$2,reason=$4,revision=revision+1 WHERE id=$1 AND revision=$5 AND state='pending'
        AND "createdBy"<>$2 AND ($3 IN ('approved','rejected')) AND ($3='rejected' OR "endsAt">now())
        RETURNING *) SELECT * FROM changed`,
        [id, actor, dto.decision, dto.reason.trim(), dto.revision],
      );
      if (!result)
        throw new ConflictException(
          'Validation impossible. Vérifiez la version, la période et l’auteur.',
        );
      await this.log(m, actor, `promotion.${result.state}`, id, {
        revision: result.revision,
      });
      return result;
    });
  }
  withdraw(actor: string, id: string, dto: RevisionDto) {
    return this.write(actor, false, async (m) => {
      const [result] = await m.query(
        `WITH changed AS (UPDATE marketing_promotions SET state='withdrawn',revision=revision+1
        WHERE id=$1 AND revision=$2 AND "createdBy"=$3 AND state='pending' RETURNING *) SELECT * FROM changed`,
        [id, dto.revision, actor],
      );
      if (!result)
        throw new ConflictException(
          'Seul l’auteur peut retirer sa proposition en attente.',
        );
      await this.log(m, actor, 'promotion.withdrawn', id, {
        revision: result.revision,
      });
      return result;
    });
  }
  audit(q: PageDto) {
    return this.page(
      `SELECT 'marketing.'||id::text id,"createdAt","actorId",action,"targetId"::text FROM marketing_audit
      UNION ALL SELECT 'sms.'||a.id,a."createdAt",a."actorId",'sms.'||a.action,a."campaignId"::text
      FROM sms_audit a JOIN sms_campaigns c ON c.id=a."campaignId" WHERE true ${managerCampaignFilter('marketing_manager')}
      UNION ALL SELECT 'push.'||l.id::text,l."createdAt",l."actorId",l.action,l."subjectId"
      FROM store_audit_logs l JOIN mobile_campaigns c ON c.id::text=l."subjectId"
      WHERE l.action LIKE 'mobile.campaign.%' AND c.category='marketing'`,
      q,
    );
  }
  private async page(sql: string, q: PageDto) {
    const [data] = await this.db.query(
      `WITH rows AS (${sql}), items AS (
      SELECT * FROM rows ORDER BY "createdAt" DESC,id DESC LIMIT $1 OFFSET $2)
      SELECT (SELECT count(*)::int FROM rows) total,coalesce((SELECT json_agg(i ORDER BY i."createdAt" DESC,i.id DESC)
        FROM items i),'[]') items`,
      [q.limit, (q.page - 1) * q.limit],
    );
    return { ...data, page: q.page, limit: q.limit };
  }
  exported(actor: string, detail: object) {
    return this.write(actor, false, (m) =>
      this.log(m, actor, 'report.export', null, detail),
    );
  }
}
