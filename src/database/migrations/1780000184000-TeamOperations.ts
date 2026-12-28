import type { MigrationInterface, QueryRunner } from 'typeorm';

export class TeamOperations1780000184000 implements MigrationInterface {
  name = 'TeamOperations1780000184000';

  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE field_assignment_history (
        id bigserial PRIMARY KEY,
        "organizationId" uuid NOT NULL REFERENCES partner_organizations(id) ON DELETE CASCADE,
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role varchar(30) NOT NULL, status varchar(20) NOT NULL, zones jsonb NOT NULL,
        "observedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
        "endedAt" timestamptz,
        baseline boolean NOT NULL DEFAULT false
      );
      CREATE UNIQUE INDEX field_one_open_assignment ON field_assignment_history("organizationId","userId") WHERE "endedAt" IS NULL;
      CREATE INDEX field_history_by_agent ON field_assignment_history("userId","observedAt");
      CREATE FUNCTION observe_field_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE changed timestamptz := clock_timestamp();
      BEGIN
        IF TG_OP = 'UPDATE' AND (OLD.role,OLD.status,OLD.zones,OLD."organizationId",OLD."userId")
          IS NOT DISTINCT FROM (NEW.role,NEW.status,NEW.zones,NEW."organizationId",NEW."userId") THEN RETURN NEW; END IF;
        IF TG_OP <> 'INSERT' AND OLD.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') THEN
          UPDATE field_assignment_history SET "endedAt"=changed
          WHERE "userId"=OLD."userId" AND "organizationId"=OLD."organizationId" AND "endedAt" IS NULL;
        END IF;
        IF TG_OP <> 'DELETE' AND NEW.role IN ('FIELD_AGENT','FIELD_SUPERVISOR') THEN
          INSERT INTO field_assignment_history("organizationId","userId",role,status,zones,"observedAt")
            VALUES (NEW."organizationId",NEW."userId",NEW.role,NEW.status,NEW.zones,changed);
        END IF;
        RETURN NULL;
      END $$;
      CREATE TRIGGER field_assignment_change AFTER INSERT OR UPDATE OR DELETE ON partner_members
        FOR EACH ROW EXECUTE FUNCTION observe_field_assignment();
      INSERT INTO field_assignment_history("organizationId","userId",role,status,zones,baseline)
        SELECT "organizationId","userId",role,status,zones,true FROM partner_members WHERE role IN ('FIELD_AGENT','FIELD_SUPERVISOR');

      CREATE TABLE field_conversion_goals (
        "organizationId" uuid NOT NULL REFERENCES partner_organizations(id) ON DELETE CASCADE,
        "agentId" uuid REFERENCES users(id) ON DELETE CASCADE,
        period varchar(7) NOT NULL, goal int NOT NULL CHECK (goal > 0),
        "setBy" uuid REFERENCES users(id) ON DELETE SET NULL, "setAt" timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX field_agent_goal ON field_conversion_goals("organizationId",period,"agentId") WHERE "agentId" IS NOT NULL;
      CREATE UNIQUE INDEX field_team_goal ON field_conversion_goals("organizationId",period) WHERE "agentId" IS NULL;

      CREATE TABLE internal_teams (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(100) NOT NULL,
        "leadId" uuid REFERENCES users(id) ON DELETE SET NULL,
        status varchar(12) NOT NULL CHECK(status IN ('ACTIVE','ARCHIVED')),
        revision int NOT NULL DEFAULT 1
      );
      CREATE UNIQUE INDEX internal_team_name ON internal_teams(lower(name));
      CREATE TABLE internal_team_members (
        "teamId" uuid NOT NULL REFERENCES internal_teams(id) ON DELETE CASCADE,
        "userId" uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        position varchar(100) NOT NULL, status varchar(12) NOT NULL CHECK(status IN ('ACTIVE','REMOVED')),
        PRIMARY KEY("teamId","userId")
      );
      CREATE TABLE internal_team_events (
        "teamId" uuid NOT NULL REFERENCES internal_teams(id) ON DELETE CASCADE,
        revision int NOT NULL,
        actor uuid REFERENCES users(id) ON DELETE SET NULL,
        "userId" uuid REFERENCES users(id) ON DELETE SET NULL,
        kind varchar(12) NOT NULL CHECK(kind IN ('TEAM','MEMBER')),
        label varchar(100) NOT NULL,
        status varchar(12) NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY("teamId",revision)
      );

      CREATE TABLE public_team_profiles (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        draft jsonb NOT NULL, published jsonb, revision integer NOT NULL DEFAULT 1,
        "updatedAt" timestamptz NOT NULL DEFAULT now(), "updatedBy" uuid REFERENCES users(id) ON DELETE SET NULL,
        "publishedAt" timestamptz, "approvedBy" uuid REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE TABLE public_team_events (
        id bigserial PRIMARY KEY, "profileId" uuid NOT NULL REFERENCES public_team_profiles(id) ON DELETE CASCADE,
        actor uuid REFERENCES users(id) ON DELETE SET NULL, action varchar(20) NOT NULL, revision integer NOT NULL,
        "createdAt" timestamptz NOT NULL DEFAULT now()
      );
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DROP TRIGGER field_assignment_change ON partner_members;
      DROP FUNCTION observe_field_assignment();
      DROP TABLE internal_team_events, internal_team_members, internal_teams;
      DROP TABLE public_team_events, public_team_profiles, field_conversion_goals, field_assignment_history;
    `);
  }
}
