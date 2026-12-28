import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RetentionSignals1780000186000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE app_update_installations
        ADD COLUMN "retentionSignals" jsonb NOT NULL DEFAULT '[]'::jsonb,
        ADD COLUMN "invalidSince" timestamptz,
        ADD COLUMN "returnedAt" timestamptz,
        ADD COLUMN "tokenRefreshedAt" timestamptz;
      CREATE INDEX retention_attempts_idx ON sms_campaign_recipients ("userId","sentAt" DESC) WHERE "sentAt" IS NOT NULL;
      CREATE TABLE retention_choices (
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel text NOT NULL CHECK (channel IN ('sms','whatsapp')),
        version integer NOT NULL DEFAULT 1, accepted boolean NOT NULL,
        "phoneProof" bytea NOT NULL, "changedAt" timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY ("userId",channel)
      );
      CREATE TABLE retention_choice_history (
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel text NOT NULL, version integer NOT NULL, accepted boolean NOT NULL,
        "changedAt" timestamptz NOT NULL, source text NOT NULL DEFAULT 'mobile-v1',
        PRIMARY KEY ("userId",channel,version)
      );
      CREATE FUNCTION retention_signal() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE event text; observed timestamptz := clock_timestamp();
      BEGIN
        IF NEW."mobileMetadata" ? 'deletedAt' OR OLD."userId" IS DISTINCT FROM NEW."userId" THEN
          NEW."retentionSignals":='[]'; NEW."invalidSince":=NULL; NEW."returnedAt":=NULL;
          NEW."tokenRefreshedAt":=NULL;
          IF NEW."mobileMetadata" ? 'deletedAt' OR NEW."userId" IS NULL THEN RETURN NEW; END IF;
          event:='linked';
        ELSIF NEW."mobileMetadata" ? '_pushFailure' THEN
          event:=NEW."mobileMetadata"->>'_pushFailure';
          NEW."mobileMetadata":=NEW."mobileMetadata"-'_pushFailure';
          IF event IN ('fcm_unregistered','expo_unregistered') THEN NEW."invalidSince":=observed; END IF;
        ELSIF NEW."updatedAt">OLD."updatedAt" THEN
          IF OLD."invalidSince" IS NOT NULL OR NEW."updatedAt"-OLD."updatedAt" >= interval '7 days' THEN
            NEW."returnedAt":=observed; event:='returned';
          ELSIF NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" THEN event:='token_changed';
          ELSIF NEW.version<>OLD.version THEN event:='version_changed';
          END IF;
          NEW."invalidSince":=NULL;
        END IF;
        IF NEW.enabled AND NEW.sequence<>OLD.sequence THEN NEW."tokenRefreshedAt":=observed; END IF;
        IF event IS NOT NULL THEN
          NEW."retentionSignals":=(jsonb_build_array(jsonb_build_object('at',observed,'event',event))
            || NEW."retentionSignals") - 12;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER retention_signal BEFORE UPDATE ON app_update_installations
        FOR EACH ROW EXECUTE FUNCTION retention_signal();
    `);
  }
  async down(q: QueryRunner) {
    await q.query(`DROP TRIGGER retention_signal ON app_update_installations;
      DROP FUNCTION retention_signal();
      DROP INDEX retention_attempts_idx;
      DROP TABLE retention_choice_history, retention_choices;
      ALTER TABLE app_update_installations DROP COLUMN "retentionSignals",DROP COLUMN "invalidSince",
        DROP COLUMN "returnedAt", DROP COLUMN "tokenRefreshedAt"`);
  }
}
