import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ReferralsService } from '../referrals/referrals.service';
import { PartnersService } from './partners.service';
import { AwardFieldBonusDto, FieldPerformanceQuery } from './field-performance.dto';
import { FIELD_TIMEZONE, fieldPeriod, shiftFieldMonth } from './field-performance-period';
import { User } from '../users/entities/user.entity';
import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';
import { assertFieldBonusAmount, fieldBonusPeriod } from './field-bonus.policy';

const PAGE_SIZE = 20;
// Source timestamps in the existing tables are UTC stored without a timezone.
const RANKING = `WITH agents AS (
  SELECT u.id,u."firstName",u."lastName",min(m."createdAt") AS joined,
    string_agg(DISTINCT o."displayName",', ' ORDER BY o."displayName") AS team
  FROM users u JOIN partner_members m ON m."userId"=u.id
  JOIN partner_organizations o ON o.id=m."organizationId"
  WHERE u."isActive"=true AND u.status IN ('active','pending_kyc')
    AND m.status='ACTIVE' AND m.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') AND m."createdAt"<$2::timestamp
    AND o.status='ACTIVE' AND o."partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'::jsonb
  GROUP BY u.id
), scores AS (
  SELECT a.*,count(d.id)::int AS registered,
    count(d.id) FILTER (WHERE EXISTS (SELECT 1 FROM trips t WHERE t."driverId"=d.id AND t.status='completed'
      AND t."completedAt">=d."createdAt" AND t."completedAt"<$2::timestamp))::int AS "activeDrivers",
    max(d."createdAt") AS "scoreReachedAt"
  FROM agents a LEFT JOIN referral_profiles p ON p."referredByUserId"=a.id
  LEFT JOIN users d ON d.id=p."userId" AND d.id<>a.id AND d.role='driver' AND d."isActive"=true
    AND d.status IN ('active','pending_kyc') AND d."createdAt">=$1::timestamp AND d."createdAt"<$2::timestamp
  GROUP BY a.id,a."firstName",a."lastName",a.joined,a.team
), ranked AS (
  SELECT *,CASE WHEN registered>0 THEN row_number() OVER (
    ORDER BY registered DESC,"activeDrivers" DESC,"scoreReachedAt" ASC NULLS LAST,joined ASC,id ASC
  )::int ELSE NULL END AS rank FROM scores
)`;

type RankRow = { id: string; firstName: string; lastName: string; team: string; registered: number; activeDrivers: number; rank: number | null };
type Ranking = { total: number; items: RankRow[]; me: RankRow | null; winner: RankRow | null };
const zero = () => ({ earnedTokens: 0, pendingTokens: 0, releasedTokens: 0, reversedTokens: 0, rewardCount: 0, amounts: [] as { currency: string; amount: number }[] });

@Injectable()
export class FieldPerformanceService {
  constructor(private readonly db: DataSource, private readonly partners: PartnersService, private readonly referrals: ReferralsService) {}

  private async ranking(manager: EntityManager, start: string, cutoff: string, userId: string | null, page: number): Promise<Ranking> {
    const [result] = await manager.query(`${RANKING} SELECT
      (SELECT count(*)::int FROM ranked) AS total,
      (SELECT row_to_json(r) FROM ranked r WHERE id=$3::uuid) AS me,
      (SELECT row_to_json(r) FROM ranked r WHERE rank=1) AS winner,
      COALESCE((SELECT jsonb_agg(r ORDER BY rank NULLS LAST,id) FROM
        (SELECT * FROM ranked ORDER BY rank NULLS LAST,id LIMIT ${PAGE_SIZE} OFFSET $4) r),'[]') AS items`,
    [start, cutoff, userId, (page - 1) * PAGE_SIZE]);
    return result;
  }

  private rankView(row: RankRow | null, userId?: string, admin = false) {
    return row ? { ...(admin ? { userId: row.id } : {}), name: admin ? `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim() : `${row.firstName || 'Agent'} ${row.lastName ? `${row.lastName[0]}.` : ''}`.trim(),
      team: row.team, rank: row.rank, registered: row.registered, activeDrivers: row.activeDrivers, isMe: row.id === userId } : null;
  }

  private async bonus(manager: EntityManager, period: string) {
    const [bonus] = await manager.query('SELECT * FROM partner_field_bonuses WHERE period=$1', [period]);
    return bonus ?? null;
  }

  async read(userId: string, organizationId: string, query: FieldPerformanceQuery) {
    const member = await this.partners.fieldMember(userId, organizationId);
    if (!['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role)) throw new ForbiddenException('Espace agent terrain requis.');
    const window = fieldPeriod(query.period), page = query.page ?? 1;
    return this.db.transaction('REPEATABLE READ', async manager => {
      await manager.query("SELECT set_config('statement_timeout','8000ms',true)");
      const fromMonth = [shiftFieldMonth(window.period, -11), '2000-01'].sort().at(-1)!;
      const from = fieldPeriod(fromMonth).start;
      const rewardRows = await manager.query(`SELECT to_char(r."createdAt" + interval '1 hour','YYYY-MM') AS period,
        r."sourceCurrency" AS currency,
        COALESCE(sum(r."rewardTokens") FILTER (WHERE r.status IN ('pending','available')),0) AS earned,
        COALESCE(sum(r."rewardTokens") FILTER (WHERE r.status='pending'),0) AS pending,
        COALESCE(sum(r."rewardTokens") FILTER (WHERE r.status='available'),0) AS released,
        COALESCE(sum(r."rewardTokens") FILTER (WHERE r.status='reversed'),0) AS reversed,
        COALESCE(sum(r."rewardAmount") FILTER (WHERE r.status IN ('pending','available')),0) AS amount,
        count(*) FILTER (WHERE r.status IN ('pending','available'))::int AS count
        FROM referral_rewards r JOIN users d ON d.id=r."referredUserId" AND d.role='driver'
        WHERE r."referrerUserId"=$1 AND r."createdAt">=$2::timestamp AND r."createdAt"<$3::timestamp
        GROUP BY period,r."sourceCurrency" ORDER BY period,r."sourceCurrency"`, [userId, from, window.cutoff]);
      const months = new Map(Array.from({ length: 12 }, (_, i) => shiftFieldMonth(fromMonth, i))
        .filter(period => period <= window.period).map(period => [period, zero()]));
      for (const row of rewardRows) {
        const month = months.get(row.period)!;
        month.earnedTokens += Number(row.earned); month.pendingTokens += Number(row.pending);
        month.releasedTokens += Number(row.released); month.reversedTokens += Number(row.reversed); month.rewardCount += row.count;
        if (Number(row.amount)) month.amounts.push({ currency: row.currency, amount: Number(row.amount) });
      }
      for (const month of months.values()) {
        for (const key of ['earnedTokens', 'pendingTokens', 'releasedTokens', 'reversedTokens'] as const) month[key] = Number(month[key].toFixed(2));
      }
      const bonuses = await manager.query('SELECT period,"amountTokens",note,"createdAt" FROM partner_field_bonuses WHERE "userId"=$1 AND period BETWEEN $2 AND $3 ORDER BY period', [userId, fromMonth, window.period]);
      const bonusByMonth = new Map(bonuses.map(b => [b.period, { tokens: Number(b.amountTokens), note: b.note, awardedAt: b.createdAt }]));
      const [stats] = await manager.query(`SELECT
        (SELECT count(*)::int FROM referral_profiles p JOIN users d ON d.id=p."userId" WHERE p."referredByUserId"=$1 AND d."createdAt">=$3::timestamp AND d."createdAt"<$4::timestamp) AS "newReferrals",
        (SELECT count(*)::int FROM trips t JOIN referral_profiles p ON p."userId"=t."driverId" WHERE p."referredByUserId"=$1 AND t.status='completed' AND t."completedAt">=$3::timestamp AND t."completedAt"<$4::timestamp AND t."completedAt">=COALESCE(p."referredAt",p."createdAt")) AS "completedTrips",
        (SELECT COALESCE(sum("contactsCount"),0)::int FROM partner_field_daily_reports WHERE "agentId"=$1 AND "organizationId"=$2 AND "reportDate">=($5 || '-01')::date AND "reportDate"<=($4::timestamp + interval '1 hour')::date AND "reportDate"<($5 || '-01')::date + interval '1 month') AS contacts`,
      [userId, organizationId, window.start, window.cutoff, window.period]);
      const ranked = await this.ranking(manager, window.start, window.cutoff, userId, page);
      const [earliest] = await manager.query(`SELECT to_char(min(at) + interval '1 hour','YYYY-MM') AS period FROM (
        SELECT "createdAt" AS at FROM referral_rewards WHERE "referrerUserId"=$1
        UNION ALL SELECT d."createdAt" FROM referral_profiles p JOIN users d ON d.id=p."userId" WHERE p."referredByUserId"=$1
        UNION ALL SELECT "createdAt" FROM partner_members WHERE "userId"=$1
      ) dates`, [userId]);
      const awarded = await this.bonus(manager, window.period);
      return { period: window.period, currentPeriod: window.currentPeriod, earliestPeriod: earliest?.period ?? window.currentPeriod, timezone: FIELD_TIMEZONE, generatedAt: new Date().toISOString(),
        earnings: months.get(window.period), bonus: bonusByMonth.get(window.period) ?? null, stats: { ...stats, registeredDrivers: ranked.me?.registered ?? 0, driversWithTrips: ranked.me?.activeDrivers ?? 0 },
        history: [...months].map(([period, earnings]) => ({ period, ...earnings, bonusTokens: (bonusByMonth.get(period) as { tokens: number } | undefined)?.tokens ?? 0 })),
        ranking: { total: ranked.total, page, hasMore: page * PAGE_SIZE < ranked.total, me: this.rankView(ranked.me, userId), items: ranked.items.map(row => this.rankView(row, userId)) },
        monthlyWinner: awarded ? { name: awarded.winnerName, registered: awarded.scoreSnapshot, isMe: awarded.userId === userId, awardedAt: awarded.createdAt } : null };
    });
  }

  /** `money=false` (responsable marketing) : la prime se résume au lauréat et à sa date, sans montant ni note. */
  async adminRanking(query: FieldPerformanceQuery, money = true) {
    const window = fieldPeriod(query.period), page = query.page ?? 1;
    return this.db.transaction('REPEATABLE READ', async manager => {
      await manager.query("SELECT set_config('statement_timeout','8000ms',true)");
      const ranked = await this.ranking(manager, window.start, window.cutoff, null, page);
      return { period: window.period, currentPeriod: window.currentPeriod, generatedAt: new Date().toISOString(), total: ranked.total, page, hasMore: page * PAGE_SIZE < ranked.total,
        winner: this.rankView(ranked.winner, undefined, true), items: ranked.items.map(row => this.rankView(row, undefined, true)), bonus: this.bonusView(await this.bonus(manager, window.period), money) };
    });
  }

  private bonusView(bonus: Record<string, unknown> | null, money: boolean) {
    if (!bonus || money) return bonus;
    return { period: bonus.period, userId: bonus.userId, winnerName: bonus.winnerName, createdAt: bonus.createdAt };
  }

  async award(adminId: string, dto: AwardFieldBonusDto) {
    if (!adminId) assertActiveSuperAdmin(null);
    assertFieldBonusAmount(dto.amountTokens);
    fieldBonusPeriod(dto.period);
    if (dto.note.trim().length < 10) throw new BadRequestException('Précisez le motif du bonus.');
    return this.db.transaction(async manager => {
      await manager.query("SELECT set_config('statement_timeout','10000ms',true)");
      assertActiveSuperAdmin(await manager.findOne(User, {
        where: { id: adminId }, select: ['role', 'status', 'isActive', 'passwordChangeRequired'],
      }));
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`zwanga:field-bonus:${dto.period}`]);
      // The month may have changed while waiting for the lock.
      const window = fieldBonusPeriod(dto.period);
      const previous = await this.bonus(manager, dto.period);
      if (previous) {
        if (previous.userId === dto.userId && Number(previous.amountTokens) === dto.amountTokens && previous.note === dto.note.trim()) return previous;
        throw new ConflictException('Le bonus de ce mois a déjà été attribué.');
      }
      const ranked = await this.ranking(manager, window.start, window.end, null, 1);
      if (!ranked.winner || ranked.winner.id !== dto.userId) throw new ConflictException('Le classement a changé ou aucun agent n’est éligible. Actualisez le classement.');
      const winner = ranked.winner;
      const [bonus] = await manager.query(`INSERT INTO partner_field_bonuses(period,"userId","amountTokens",note,"scoreSnapshot","activeDriversSnapshot","winnerName","issuedBy")
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [dto.period, dto.userId, dto.amountTokens, dto.note.trim(), winner.registered, winner.activeDrivers, this.rankView(winner)!.name, adminId]);
      await this.referrals.creditFieldPerformanceBonus(manager, dto.userId, bonus.id, dto.amountTokens, `Bonus meilleur agent · ${dto.period}`);
      return bonus;
    });
  }
}
