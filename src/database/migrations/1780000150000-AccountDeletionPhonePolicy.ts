import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Release only explicitly self-deleted identities; old tombstones stay closed. */
export class AccountDeletionPhonePolicy1780000150000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const own = !runner.isTransactionActive;
    if (own) await runner.startTransaction();
    try {
      const [old] = await runner.query(`SELECT current_setting('lock_timeout') AS lock_timeout,
        current_setting('statement_timeout') AS statement_timeout`);
      await runner.query("SELECT set_config('lock_timeout','3s',true), set_config('statement_timeout','30s',true)");
      await runner.query('LOCK TABLE public.users IN ACCESS EXCLUSIVE MODE');
      await runner.query('ALTER TABLE public.users ADD COLUMN IF NOT EXISTS "deletionSource" text');
      await runner.query(`DO $check$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.users'::regclass
          AND conname='CHK_users_deletion_source') THEN
          ALTER TABLE public.users ADD CONSTRAINT "CHK_users_deletion_source"
            CHECK ("deletionSource" IS NULL OR "deletionSource" IN ('self','admin','unknown'));
        END IF;
      END $check$`);
      await runner.query(`ALTER TABLE public.user_phone_identities
        ADD COLUMN "blockedAt" timestamptz`);
      // No inferred self-deletions: the old system did not retain the actor.
      await runner.query(`UPDATE public.users SET "deletionSource"='unknown'
        WHERE "deletedAt" IS NOT NULL AND "deletionSource" IS NULL`);
      await runner.query(`UPDATE public.user_phone_identities p SET "blockedAt"=CURRENT_TIMESTAMP
        FROM public.users u WHERE u.status='suspended' AND p."deletedAt" IS NULL
          AND (p."userId"=u.id OR (p."userId" IS NULL AND p.phone=public.zwanga_canonical_phone(u.phone)))`);

      await runner.query(`CREATE OR REPLACE FUNCTION public.zwanga_guard_phone_identity()
        RETURNS trigger LANGUAGE plpgsql AS $fn$
        DECLARE canonical text; claimed uuid; retired timestamptz; blocked timestamptz;
          removed boolean; origin text; owner_id uuid; old_phone text;
        BEGIN
          IF TG_OP <> 'INSERT' THEN
            owner_id := OLD.id;
            old_phone := public.zwanga_canonical_phone(OLD.phone);
          ELSE owner_id := NEW.id;
          END IF;
          IF TG_OP = 'DELETE' THEN
            canonical := old_phone;
            removed := true;
            origin := COALESCE(OLD."deletionSource", 'unknown');
            IF OLD.status='suspended' THEN origin := 'admin'; END IF;
          ELSE
            IF TG_OP = 'UPDATE' THEN
              IF OLD."deletedAt" IS NOT NULL THEN
                NEW."deletedAt" := OLD."deletedAt";
                NEW."deletionSource" := COALESCE(OLD."deletionSource", 'unknown');
              ELSIF NEW.phone IS NULL AND NEW.status='inactive' AND NEW."isActive"=false
                AND NEW."firstName"='Compte' AND NEW."lastName"='supprimé'
                AND NEW.email IS NULL AND NEW."googleId" IS NULL AND NEW."appleId" IS NULL THEN
                -- Rolling deployments with an old API must remain conservative.
                NEW."deletedAt" := COALESCE(NEW."deletedAt", CURRENT_TIMESTAMP);
              END IF;
            END IF;
            removed := NEW."deletedAt" IS NOT NULL;
            origin := COALESCE(NEW."deletionSource", 'unknown');
            canonical := public.zwanga_canonical_phone(NEW.phone);
            IF NEW.phone IS NOT NULL AND canonical IS NULL THEN
              RAISE EXCEPTION 'Invalid phone identity' USING ERRCODE='23514', CONSTRAINT='CHK_users_phone_identity';
            END IF;
          END IF;

          IF removed THEN
            -- A self-service request cannot erase a previous administrative block,
            -- including the intermediate inactive state of account retirement.
            IF origin='self' AND (EXISTS (SELECT 1 FROM public.user_phone_identities
              WHERE ("userId"=owner_id OR phone=old_phone) AND ("blockedAt" IS NOT NULL OR "deletedAt" IS NOT NULL))
              OR (TG_OP <> 'INSERT' AND OLD.status='suspended')) THEN origin := 'admin'; END IF;
            IF TG_OP <> 'DELETE' THEN
              IF NEW.phone IS NOT NULL AND
                (origin='self' OR TG_OP='INSERT' OR NEW.phone IS DISTINCT FROM OLD.phone) THEN
                RAISE EXCEPTION 'Deleted phone identity' USING ERRCODE='23514', CONSTRAINT='CHK_users_deleted_phone';
              END IF;
              NEW."deletionSource" := origin;
              NEW."isActive" := false;
              NEW.status := 'inactive';
            END IF;
            IF origin='self' THEN
              -- Release only this account's reservation. Retrying or purging an old
              -- deleted row must never touch a new account using the same number.
              DELETE FROM public.user_phone_identities WHERE "userId"=owner_id
                AND "deletedAt" IS NULL AND "blockedAt" IS NULL;
            ELSE
              UPDATE public.user_phone_identities SET "deletedAt"=COALESCE("deletedAt",CURRENT_TIMESTAMP), "userId"=NULL
                WHERE "userId"=owner_id;
              IF TG_OP <> 'INSERT' THEN canonical := old_phone; END IF;
              IF canonical IS NOT NULL THEN
                INSERT INTO public.user_phone_identities AS identity(phone,"userId","deletedAt")
                  VALUES(canonical,NULL,CURRENT_TIMESTAMP)
                  ON CONFLICT(phone) DO UPDATE SET "userId"=NULL,
                    "deletedAt"=COALESCE(identity."deletedAt",EXCLUDED."deletedAt")
                  WHERE identity."userId"=owner_id OR identity."userId" IS NULL;
              END IF;
            END IF;
            IF TG_OP='DELETE' THEN RETURN OLD; END IF;
            RETURN NEW;
          END IF;

          NEW."deletionSource" := NULL;
          IF TG_OP='UPDATE' THEN
            IF NEW.phone IS DISTINCT FROM OLD.phone THEN
              IF OLD.status IN ('suspended','inactive') OR OLD."isActive"=false OR EXISTS (
                SELECT 1 FROM public.user_phone_identities WHERE "userId"=OLD.id AND "blockedAt" IS NOT NULL) THEN
                RAISE EXCEPTION 'Blocked phone identity' USING ERRCODE='23514', CONSTRAINT='CHK_users_blocked_phone';
              END IF;
              DELETE FROM public.user_phone_identities WHERE "userId"=OLD.id
                AND phone IS DISTINCT FROM canonical AND "deletedAt" IS NULL AND "blockedAt" IS NULL;
            ELSE
              IF NEW.status='suspended' THEN
                UPDATE public.user_phone_identities SET "blockedAt"=COALESCE("blockedAt",CURRENT_TIMESTAMP)
                  WHERE "userId"=NEW.id OR ("userId" IS NULL AND phone=canonical);
              ELSIF OLD.status='suspended' AND NEW.status IN ('active','pending_kyc') AND NEW."isActive"=true THEN
                -- Existing admin reactivation restores this account, not a new one.
                UPDATE public.user_phone_identities SET "blockedAt"=NULL
                  WHERE "userId"=NEW.id AND "deletedAt" IS NULL;
              END IF;
              RETURN NEW;
            END IF;
          END IF;
          IF canonical IS NOT NULL THEN
            INSERT INTO public.user_phone_identities AS identity(phone,"userId") VALUES(canonical,NEW.id)
              ON CONFLICT(phone) DO UPDATE SET phone=identity.phone
              RETURNING "userId","deletedAt","blockedAt" INTO claimed,retired,blocked;
            IF retired IS NOT NULL THEN
              RAISE EXCEPTION 'Deleted phone identity' USING ERRCODE='23514', CONSTRAINT='CHK_users_deleted_phone';
            END IF;
            IF blocked IS NOT NULL THEN
              RAISE EXCEPTION 'Blocked phone identity' USING ERRCODE='23514', CONSTRAINT='CHK_users_blocked_phone';
            END IF;
            IF claimed IS DISTINCT FROM NEW.id THEN
              RAISE EXCEPTION 'Phone identity unavailable' USING ERRCODE='23505', CONSTRAINT='UQ_users_phone_identity';
            END IF;
            IF NEW.status='suspended' THEN
              UPDATE public.user_phone_identities SET "blockedAt"=CURRENT_TIMESTAMP WHERE phone=canonical;
            END IF;
            NEW.phone := canonical;
          END IF;
          RETURN NEW;
        END $fn$`);
      await runner.query('DROP TRIGGER users_phone_identity_write ON public.users');
      await runner.query(`CREATE TRIGGER users_phone_identity_write
        BEFORE INSERT OR UPDATE OF phone, "deletedAt", "deletionSource", "firstName", "lastName", status, "isActive"
        ON public.users FOR EACH ROW EXECUTE FUNCTION public.zwanga_guard_phone_identity()`);
      await runner.query("SELECT set_config('lock_timeout',$1,true), set_config('statement_timeout',$2,true)",
        [old.lock_timeout, old.statement_timeout]);
      if (own) await runner.commitTransaction();
    } catch (error) {
      if (own && runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    }
  }

  down(): Promise<void> {
    return Promise.reject(new Error('Phone deletion provenance requires explicit review; automatic rollback is disabled.'));
  }
}
