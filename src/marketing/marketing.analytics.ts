import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ProviderSingleFlight } from '../common/provider-work';
import { managerCampaignFilter } from '../sms-marketing/sms.manager';
import {
  AudienceDto,
  OverviewDto,
  PeriodDto,
  TripsDto,
  period,
  tripInterval,
} from './marketing.dto';
import { tripStatistics } from './marketing.trips';

// UTC timestamps in the legacy tables. A calendar day starts at midnight in Kinshasa.
const bounds = `SELECT ($1::date::timestamp AT TIME ZONE 'Africa/Kinshasa') AT TIME ZONE 'UTC' lo,
  least(now() AT TIME ZONE 'UTC', (($2::date+1)::timestamp AT TIME ZONE 'Africa/Kinshasa') AT TIME ZONE 'UTC') hi`;
const rides = `SELECT t."driverId" uid,t."completedAt" finished FROM trips t
  WHERE t.status='completed' AND t."completedAt" IS NOT NULL
  UNION ALL SELECT b."passengerId",t."completedAt" FROM bookings b JOIN trips t ON b."tripId"=t.id
  WHERE b.status='completed' AND t.status='completed' AND t."completedAt" IS NOT NULL`;
const roleFilter = `u.role IN ('driver','passenger') AND u."deletedAt" IS NULL AND ($3::text IS NULL OR u.role::text=$3)`;
const retentionDays = [7, 30, 90];
const retention = retentionDays.map(
  (
    d,
  ) => `count(*) FILTER(WHERE p.signed+interval '${d + 7} days' <= now() AT TIME ZONE 'UTC')::int "eligible${d}",
  count(*) FILTER(WHERE p.signed+interval '${d + 7} days' <= now() AT TIME ZONE 'UTC' AND p."back${d}")::int "retained${d}"`,
);
const summary = `WITH b AS (${bounds}), people AS MATERIALIZED (
  SELECT u.id,u."createdAt" signed,u.role,u."isPhoneVerified" verified
  FROM users u,b WHERE ${roleFilter} AND u."createdAt"<b.hi
), activity AS (
  SELECT u.id,u.signed,u.verified,u.role,min(r.finished) first_ride,
    ${retentionDays
      .map(
        (d) => `bool_or(r.finished>=u.signed+interval '${d} days'
      AND r.finished<u.signed+interval '${d + 7} days') "back${d}"`,
      )
      .join(',')}
  FROM people u CROSS JOIN b LEFT JOIN (${rides}) r ON r.uid=u.id AND r.finished>=u.signed AND r.finished<now() AT TIME ZONE 'UTC'
  WHERE u.signed>=b.lo GROUP BY u.id,u.signed,u.verified,u.role
), pro AS (
  SELECT s."userId",s."startDate",s."endDate",s.status,
    row_number() OVER(PARTITION BY s."userId" ORDER BY s."startDate",s.id) n
  FROM subscriptions s JOIN people u ON u.id=s."userId",b
  WHERE s.plan='pro' AND s.status IN ('active','expired') AND s."startDate"<b.hi
)
SELECT count(*)::int registrations,
 count(*) FILTER(WHERE p.role='driver')::int drivers,
 count(*) FILTER(WHERE p.role='passenger')::int passengers,
 count(*) FILTER(WHERE p.verified)::int verified,
 count(p.first_ride) FILTER(WHERE p.first_ride<b.hi)::int "firstTrips",
 count(p.first_ride) FILTER(WHERE p.verified AND p.first_ride<b.hi)::int "verifiedFirstTrips",
 count(f."referredByUserId")::int referred,
 count(f."referredByUserId") FILTER(WHERE p.first_ride<b.hi)::int "referredFirstTrips",
 ${retention.join(',')},
 (SELECT count(DISTINCT r.uid)::int FROM (${rides}) r JOIN people u ON u.id=r.uid,b WHERE r.finished>=b.lo AND r.finished<b.hi) AS "activeRiders",
 (SELECT count(*)::int FROM trips t JOIN people u ON u.id=t."driverId",b WHERE t."createdAt">=b.lo AND t."createdAt"<b.hi) AS "publishedTrips",
 (SELECT count(*)::int FROM trips t JOIN people u ON u.id=t."driverId",b WHERE t.status='completed' AND t."completedAt">=b.lo AND t."completedAt"<b.hi) AS "completedTrips",
 (SELECT count(*)::int FROM trip_requests q JOIN people u ON u.id=q."passengerId",b WHERE q."deletedAt" IS NULL AND q."createdAt">=b.lo AND q."createdAt"<b.hi) AS requests,
 (SELECT count(DISTINCT "userId")::int FROM pro,b WHERE "endDate">=b.hi) AS "proAtEnd",
 (SELECT count(*)::int FROM pro,b WHERE n=1 AND "startDate">=b.lo) AS "firstPro",
 (SELECT count(*)::int FROM pro,b WHERE n>1 AND "startDate">=b.lo) AS "repeatPro"
 FROM activity p CROSS JOIN b LEFT JOIN referral_profiles f ON f."userId"=p.id`;

type Counts = Record<string, number>;
export const rate = (n: number, d: number) =>
  d ? Math.round((n * 10000) / d) / 100 : null;
function indicators(row: Counts) {
  return {
    ...(row as Record<
      | 'registrations'
      | 'drivers'
      | 'passengers'
      | 'verified'
      | 'firstTrips'
      | 'verifiedFirstTrips'
      | 'referred'
      | 'referredFirstTrips'
      | 'activeRiders'
      | 'publishedTrips'
      | 'completedTrips'
      | 'requests'
      | 'proAtEnd'
      | 'firstPro'
      | 'repeatPro',
      number
    >),
    verifiedConversionPercent: rate(row.verifiedFirstTrips, row.verified),
    retention: retentionDays.map((day) => ({
      day,
      eligible: row[`eligible${day}`],
      retained: row[`retained${day}`],
      percent: rate(row[`retained${day}`], row[`eligible${day}`]),
    })),
  };
}

@Injectable()
export class MarketingAnalytics {
  private readonly reads = new ProviderSingleFlight();
  private readonly cache = new Map<string, { expires: number; value: unknown }>();

  constructor(private readonly db: DataSource) {}

  // Aggregate views only. Never cache audience, campaign or authorization data.
  private stats<T>(key: string, work: (m: EntityManager) => Promise<T>): Promise<T> {
    return this.reads.run(key, async () => {
      const cached = this.cache.get(key);
      if (cached && cached.expires > Date.now()) return cached.value as T;
      const value = await this.read(work);
      this.cache.delete(key);
      if (this.cache.size >= 16) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { expires: Date.now() + 15_000, value });
      return value;
    });
  }

  private read<T>(work: (m: EntityManager) => Promise<T>) {
    return this.db.transaction('REPEATABLE READ', async (m) => {
      await m.query(
        "SET TRANSACTION READ ONLY; SET LOCAL TIME ZONE 'UTC'; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='2s'",
      );
      return work(m);
    });
  }

  overview(q: OverviewDto) {
    const window = period(q),
      interval = q.interval ?? 'day',
      role = q.role ?? null;
    return this.stats(JSON.stringify(['overview', window.from, window.to, interval, role]), async (m) => {
      const [current] = await m.query(summary, [window.from, window.to, role]);
      const [previous] = await m.query(summary, [
        window.previousFrom,
        window.previousTo,
        role,
      ]);
      const series = await m.query(
        `WITH days AS (SELECT generate_series(date_trunc($4::text,$1::date::timestamp),
          date_trunc($4::text,$2::date::timestamp),('1 '||$4)::interval) bucket),
        grouped AS (SELECT date_trunc($4, (u."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Africa/Kinshasa') bucket,
            count(*)::int registrations,count(*) FILTER(WHERE u.role='driver')::int drivers,
            count(*) FILTER(WHERE u.role='passenger')::int passengers
          FROM users u,(${bounds}) b WHERE ${roleFilter} AND u."createdAt">=b.lo AND u."createdAt"<b.hi GROUP BY 1)
        SELECT greatest(bucket::date,$1::date)::text AS "from", coalesce(registrations,0) registrations,
        coalesce(drivers,0) drivers,coalesce(passengers,0) passengers FROM days LEFT JOIN grouped USING(bucket) ORDER BY bucket`,
        [window.from, window.to, role, interval],
      );
      return {
        window,
        interval,
        role,
        current: indicators(current),
        previous: indicators(previous),
        series: series as {
          from: string;
          registrations: number;
          drivers: number;
          passengers: number;
        }[],
      };
    });
  }

  trips(q: TripsDto) {
    // Valider avant d'ouvrir la transaction : une période fautive ne touche pas la base.
    const window = period(q);
    const interval = tripInterval(window.days, q.interval);
    return this.stats(JSON.stringify(['trips', window.from, window.to, interval]), m =>
      tripStatistics(m, { from: window.from, to: window.to, interval }),
    );
  }

  audience(q: AudienceDto) {
    return this.read(async (m) => {
      const [row] = await m.query(
        `SELECT count(*)::int accounts,count(*) FILTER(WHERE u.role='driver')::int drivers,
        count(*) FILTER(WHERE u.role='passenger')::int passengers FROM users u
        WHERE ($1::text IS NULL OR u.role::text=$1) AND u.role IN ('driver','passenger')
        AND public.marketing_matches(u.id,$2::jsonb)`,
        [q.role ?? null, JSON.stringify(q)],
      );
      return row;
    });
  }

  zones(q: PeriodDto) {
    const window = period(q);
    return this.read(async (m) => ({
      window,
      items: await m.query(
        `WITH b AS (${bounds}), events AS (
      SELECT a."departureZoneId" zone,t."driverId" uid,'trip' kind,t.status::text status FROM trips t
        JOIN zone_assignments a ON a."tripId"=t.id,b WHERE t."createdAt">=b.lo AND t."createdAt"<b.hi
      UNION ALL SELECT a."departureZoneId",q."passengerId",'request',q.status::text FROM trip_requests q
        JOIN zone_assignments a ON a."requestId"=q.id,b WHERE q."deletedAt" IS NULL AND q."createdAt">=b.lo AND q."createdAt"<b.hi
    ), totals AS (
      SELECT zone,count(DISTINCT uid) accounts,count(*) FILTER(WHERE kind='trip')::int trips,
        count(*) FILTER(WHERE kind='trip' AND status='completed')::int completed,
        count(*) FILTER(WHERE kind='request')::int requests,
        count(*) FILTER(WHERE kind='request' AND status='expired')::int expired FROM events GROUP BY zone
    ) SELECT z.id,z.name,ST_AsGeoJSON(ST_PointOnSurface(z.boundary))::json point,
      coalesce(accounts,0)<5 suppressed,CASE WHEN accounts>=5 THEN trips END trips,
      CASE WHEN accounts>=5 THEN completed END completed,CASE WHEN accounts>=5 THEN requests END requests,
      CASE WHEN accounts>=5 THEN expired END expired
      FROM zones z LEFT JOIN totals ON zone=z.id WHERE z.active ORDER BY z.name,z.id`,
        [window.from, window.to],
      ),
    }));
  }

  field(q: PeriodDto) {
    const window = period(q);
    return this.read(async (m) => ({
      window,
      items: await m.query(
        `WITH b AS (${bounds}), agents AS (
      SELECT u.id,u."firstName",min(m."createdAt") joined,string_agg(DISTINCT o."displayName",', ' ORDER BY o."displayName") team
      FROM partner_members m JOIN users u ON u.id=m."userId" JOIN partner_organizations o ON o.id=m."organizationId",b
      WHERE u."isActive" AND u."deletedAt" IS NULL AND u.status IN ('active','pending_kyc') AND m.status='ACTIVE'
        AND m.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') AND m."createdAt"<b.hi AND o.status='ACTIVE'
        AND o."partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'::jsonb GROUP BY u.id,u."firstName"
    ), conversions AS (
      SELECT p."referredByUserId" agent,u.id,u.role,EXISTS(SELECT 1 FROM (${rides}) r WHERE r.uid=u.id
        AND r.finished>=coalesce(p."referredAt",u."createdAt") AND r.finished<b.hi) converted
      FROM referral_profiles p JOIN users u ON u.id=p."userId" JOIN agents a ON a.id=p."referredByUserId",b
      WHERE u."deletedAt" IS NULL AND u.id<>a.id AND u.role IN ('passenger','driver')
        AND coalesce(p."referredAt",u."createdAt")>=greatest(b.lo,a.joined) AND coalesce(p."referredAt",u."createdAt")<b.hi
    ) SELECT a.id "agentId",a."firstName",a.team,count(c.id)::int referred,
      count(c.id) FILTER(WHERE c.role='driver')::int drivers,count(c.id) FILTER(WHERE c.converted)::int converted
      FROM agents a LEFT JOIN conversions c ON c.agent=a.id GROUP BY a.id,a."firstName",a.team ORDER BY converted DESC,referred DESC,a.id`,
        [window.from, window.to],
      ),
    }));
  }

  smsPerformance(id: string) {
    return this.read(async (m) => {
      const [campaign] = await m.query(
        `SELECT id,status,"startedAt",coalesce("startedAt"+interval '7 days'<=now(),false) mature
        FROM sms_campaigns WHERE id=$1 ${managerCampaignFilter('marketing_manager')}`,
        [id],
      );
      if (!campaign) throw new NotFoundException('Campagne introuvable.');
      const [row] = await m.query(
        `WITH groups AS (
          SELECT "userId" uid,false held,status,segments FROM sms_campaign_recipients WHERE "campaignId"=$1
          UNION ALL SELECT "userId",true,NULL,0 FROM marketing_sms_control WHERE "campaignId"=$1
        ), results AS (
          SELECT g.*,EXISTS(SELECT 1 FROM (${rides}) r WHERE r.uid=g.uid AND r.finished>=$2::timestamptz AT TIME ZONE 'UTC'
            AND r.finished<least(now(),$2::timestamptz+interval '7 days') AT TIME ZONE 'UTC') converted FROM groups g
        ) SELECT count(*) FILTER(WHERE NOT held)::int assigned, count(*) FILTER(WHERE held)::int controls,
          count(*) FILTER(WHERE NOT held AND converted)::int conversions,
          count(*) FILTER(WHERE held AND converted)::int "controlConversions",
          count(*) FILTER(WHERE status IN ('sent','delivered'))::int accepted,
          count(*) FILTER(WHERE status='delivered')::int delivered,
          coalesce(sum(segments) FILTER(WHERE status IN ('sent','delivered')),0)::int "acceptedSegments"
        FROM results`,
        [id, campaign.startedAt],
      );
      const treatment = rate(row.conversions, row.assigned),
        control = rate(row.controlConversions, row.controls);
      return {
        ...campaign,
        ...row,
        conversionPercent: treatment,
        controlPercent: control,
        differencePoints:
          treatment === null || control === null
            ? null
            : Number((treatment - control).toFixed(2)),
      };
    });
  }
}
