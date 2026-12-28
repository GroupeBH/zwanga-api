import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PersonalDocuments1780000185000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE personal_document_versions (
      id uuid PRIMARY KEY, family uuid NOT NULL, version int NOT NULL CHECK (version > 0),
      title text NOT NULL, source text NOT NULL, acceptance boolean NOT NULL,
      author uuid NOT NULL, revision int NOT NULL DEFAULT 1,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      "publishedAt" timestamptz, "archivedAt" timestamptz,
      UNIQUE (family,version)
    );
    CREATE UNIQUE INDEX personal_document_active ON personal_document_versions(family)
      WHERE "publishedAt" IS NOT NULL AND "archivedAt" IS NULL;
    CREATE TABLE personal_documents (
      id uuid PRIMARY KEY, "templateId" uuid NOT NULL REFERENCES personal_document_versions(id),
      "recipientId" uuid NOT NULL, "organizationId" uuid, "vehicleId" uuid, issuer uuid NOT NULL,
      "issuedAt" timestamptz NOT NULL DEFAULT now(), content text NOT NULL, variables jsonb NOT NULL,
      pdf bytea NOT NULL, digest text NOT NULL,
      "openedAt" timestamptz, "acceptedAt" timestamptz,
      CHECK ("acceptedAt" IS NULL OR "openedAt" IS NOT NULL)
    );
    CREATE INDEX personal_document_recipient ON personal_documents("recipientId","issuedAt" DESC,id);
    CREATE INDEX personal_document_history ON personal_documents("templateId","issuedAt" DESC,id);
    CREATE TABLE personal_document_events (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      "templateId" uuid NOT NULL REFERENCES personal_document_versions(id),
      "documentId" uuid REFERENCES personal_documents(id), actor uuid NOT NULL,
      event text NOT NULL, at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX personal_document_audit ON personal_document_events("templateId",id DESC);
    CREATE FUNCTION protect_document_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_TABLE_NAME = 'personal_document_versions' THEN
        IF OLD."publishedAt" IS NOT NULL AND
          ((to_jsonb(OLD)-'archivedAt') IS DISTINCT FROM (to_jsonb(NEW)-'archivedAt') OR
           OLD."archivedAt" IS NOT NULL) THEN
          RAISE EXCEPTION 'Published version cannot be edited';
        END IF;
      ELSIF (to_jsonb(OLD)-'openedAt'-'acceptedAt') IS DISTINCT FROM
          (to_jsonb(NEW)-'openedAt'-'acceptedAt')
          OR (OLD."openedAt" IS NOT NULL AND NEW."openedAt" IS DISTINCT FROM OLD."openedAt")
          OR (OLD."acceptedAt" IS NOT NULL AND NEW."acceptedAt" IS DISTINCT FROM OLD."acceptedAt") THEN
        RAISE EXCEPTION 'Issued document cannot be edited';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER protect_document_version BEFORE UPDATE ON personal_document_versions
      FOR EACH ROW EXECUTE FUNCTION protect_document_snapshot();
    CREATE TRIGGER protect_document_instance BEFORE UPDATE ON personal_documents
      FOR EACH ROW EXECUTE FUNCTION protect_document_snapshot();`);
  }

  async down(runner: QueryRunner) {
    await runner.query(`DO $$ BEGIN IF EXISTS(SELECT FROM personal_document_versions) THEN
      RAISE EXCEPTION 'Preserve existing document versions'; END IF; END $$;
      DROP TABLE personal_document_events, personal_documents, personal_document_versions;
      DROP FUNCTION protect_document_snapshot();`);
  }
}
