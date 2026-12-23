import type { MigrationInterface, QueryRunner } from 'typeorm';

// Shared by audience counts, SMS freezing and push delivery. No dynamic SQL or
// elevated database privileges. Unknown segments never match.
export const marketingSegmentFunction = `
CREATE FUNCTION public.marketing_matches(uid uuid, filters jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE STRICT AS $$
DECLARE account record;
BEGIN
  SELECT role,"createdAt","lastLoginAt" INTO account FROM users WHERE id=uid AND role IN ('driver','passenger')
    AND "deletedAt" IS NULL AND "isActive" AND status NOT IN ('suspended','inactive');
  IF NOT FOUND THEN RETURN false; END IF;
  IF filters->>'zoneId' IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM zones WHERE id=(filters->>'zoneId')::uuid AND active)
      OR NOT EXISTS (
        SELECT 1 FROM trips t JOIN zone_assignments z ON z."tripId"=t.id
          WHERE t."driverId"=uid AND t."createdAt">=(now() AT TIME ZONE 'UTC')-interval '90 days'
            AND z."departureZoneId"=(filters->>'zoneId')::uuid
        UNION ALL
        SELECT 1 FROM trip_requests q JOIN zone_assignments z ON z."requestId"=q.id
          WHERE q."passengerId"=uid AND q."deletedAt" IS NULL AND q."createdAt">=(now() AT TIME ZONE 'UTC')-interval '90 days'
            AND z."departureZoneId"=(filters->>'zoneId')::uuid
        UNION ALL
        SELECT 1 FROM bookings b JOIN trips t ON t.id=b."tripId" JOIN zone_assignments z ON z."tripId"=t.id
          WHERE b."passengerId"=uid AND b.status='completed' AND t.status='completed'
            AND t."completedAt">=(now() AT TIME ZONE 'UTC')-interval '90 days'
            AND z."departureZoneId"=(filters->>'zoneId')::uuid
      ) THEN RETURN false; END IF;
  END IF;
  CASE COALESCE(filters->>'segment','all')
    WHEN 'all' THEN RETURN true;
    WHEN 'new_passengers_without_trip' THEN
      RETURN account.role='passenger' AND account."createdAt" <= (now() AT TIME ZONE 'UTC')-interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM bookings b JOIN trips t ON t.id=b."tripId"
          WHERE b."passengerId"=uid AND b.status='completed' AND t.status='completed');
    WHEN 'verified_drivers_without_publication' THEN
      RETURN account.role='driver' AND (SELECT status::text FROM kyc_documents WHERE "userId"=uid
        ORDER BY "createdAt" DESC,id DESC LIMIT 1)='approved'
        AND NOT EXISTS(SELECT 1 FROM trips WHERE "driverId"=uid);
    WHEN 'inactive_drivers' THEN
      RETURN account.role='driver' AND coalesce(account."lastLoginAt",account."createdAt") < (now() AT TIME ZONE 'UTC')-interval '30 days'
        AND NOT EXISTS(SELECT 1 FROM trips WHERE "driverId"=uid AND greatest("createdAt","completedAt")>=(now() AT TIME ZONE 'UTC')-interval '30 days');
    WHEN 'one_booking' THEN
      RETURN account.role='passenger' AND (SELECT count(*) FROM (SELECT 1 FROM bookings WHERE "passengerId"=uid LIMIT 2) b)=1;
    WHEN 'pro_expiring' THEN
      RETURN (SELECT max("endDate") FROM subscriptions WHERE "userId"=uid AND plan='pro'
        AND status='active' AND "startDate"<=(now() AT TIME ZONE 'UTC') AND "endDate">(now() AT TIME ZONE 'UTC'))
        <= (now() AT TIME ZONE 'UTC')+interval '7 days';
    WHEN 'referred_without_trip' THEN
      RETURN EXISTS(SELECT 1 FROM referral_profiles WHERE "userId"=uid AND "referredByUserId" IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM trips WHERE "driverId"=uid AND status='completed')
        AND NOT EXISTS(SELECT 1 FROM bookings b JOIN trips t ON t.id=b."tripId"
          WHERE b."passengerId"=uid AND b.status='completed' AND t.status='completed');
    ELSE RETURN false;
  END CASE;
END $$;`;

export class MarketingManager1780000172000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      `ALTER TYPE public.users_role_enum ADD VALUE IF NOT EXISTS 'marketing_manager'`,
    );
    // The previous check only allowed three non-driver roles, excluding even marketer.
    // Cast to text so PostgreSQL never uses the newly added enum value before commit.
    await q.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS "CHK_users_role_is_driver_consistency",
      ADD CONSTRAINT "CHK_users_role_is_driver_consistency"
      CHECK ("isDriver" IS NOT DISTINCT FROM (role::text='driver')) NOT VALID;
      ALTER TABLE users VALIDATE CONSTRAINT "CHK_users_role_is_driver_consistency";
      CREATE TABLE marketing_sms_budget (
        id boolean PRIMARY KEY DEFAULT true CHECK (id), "dailyCredits" int NOT NULL DEFAULT 0 CHECK ("dailyCredits" BETWEEN 0 AND 1000000000),
        day date NOT NULL DEFAULT (now() AT TIME ZONE 'Africa/Kinshasa')::date,
        used int NOT NULL DEFAULT 0 CHECK (used>=0), revision integer NOT NULL DEFAULT 1
      );
      INSERT INTO marketing_sms_budget(id) VALUES(true);
      CREATE TABLE marketing_promotions (
        id uuid PRIMARY KEY, code varchar(32) NOT NULL UNIQUE, title varchar(100) NOT NULL,
        "discountPercent" smallint NOT NULL CHECK ("discountPercent" BETWEEN 1 AND 100),
        "startsAt" timestamptz NOT NULL, "endsAt" timestamptz NOT NULL CHECK ("endsAt">"startsAt"),
        "maxUses" integer NOT NULL CHECK ("maxUses">0), "createdBy" uuid NOT NULL REFERENCES users(id),
        "reviewedBy" uuid REFERENCES users(id), "reviewedAt" timestamptz, reason varchar(250),
        state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected','withdrawn')),
        revision int NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX marketing_promotions_created ON marketing_promotions ("createdAt" DESC,id);
      CREATE TABLE marketing_audit (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "actorId" uuid NOT NULL, action text NOT NULL,
        "targetId" uuid, detail jsonb NOT NULL DEFAULT '{}', "createdAt" timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX marketing_audit_recent ON marketing_audit ("createdAt" DESC,id DESC);
      CREATE TABLE marketing_sms_control (
        "campaignId" uuid NOT NULL REFERENCES sms_campaigns(id) ON DELETE CASCADE,
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, "createdAt" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("campaignId","userId")
      );`);
    await q.query(marketingSegmentFunction);
  }
  async down(q: QueryRunner) {
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM users WHERE role::text='marketing_manager')
        OR EXISTS (SELECT 1 FROM marketing_audit) OR EXISTS (SELECT 1 FROM marketing_promotions)
        OR EXISTS (SELECT 1 FROM marketing_sms_control)
        OR EXISTS (SELECT 1 FROM sms_campaigns WHERE audience ?| ARRAY['segment','zoneId','controlPercent'])
        OR EXISTS (SELECT 1 FROM mobile_campaigns WHERE audience ?| ARRAY['segment','zoneId'])
      THEN RAISE EXCEPTION 'Marketing accounts, campaigns or audit history in use'; END IF;
      END $$;
      DROP FUNCTION public.marketing_matches(uuid,jsonb);
      DROP TABLE marketing_sms_control, marketing_audit, marketing_promotions, marketing_sms_budget;
      ALTER TABLE users DROP CONSTRAINT "CHK_users_role_is_driver_consistency",
        ADD CONSTRAINT "CHK_users_role_is_driver_consistency" CHECK
        (role::text IN ('driver','passenger','admin','super_admin','marketer') AND "isDriver" IS NOT DISTINCT FROM (role::text='driver'));`);
    // PostgreSQL cannot drop a single enum label. The restored check rejects it.
  }
}
