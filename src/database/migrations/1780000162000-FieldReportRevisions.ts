import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historique des rapports journaliers terrain : chaque enregistrement qui change le contenu
 * ajoute une version. L'agent ne voit que la dernière ; les admins Zwanga les voient toutes.
 * Les rapports existants deviennent leur version 1 (leurs versions antérieures n'étaient pas gardées).
 */
export class FieldReportRevisions1780000162000 implements MigrationInterface {
  name = 'FieldReportRevisions1780000162000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE partner_field_daily_reports
      ADD COLUMN "revisionCount" integer NOT NULL DEFAULT 1 CHECK ("revisionCount" >= 1)`);
    await runner.query(`CREATE TABLE partner_field_report_revisions (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
      "reportId" uuid NOT NULL REFERENCES partner_field_daily_reports(id) ON DELETE CASCADE,
      revision integer NOT NULL CHECK (revision >= 1),
      "contactsCount" integer NOT NULL CHECK ("contactsCount" >= 0),
      zone varchar(100),
      summary text NOT NULL,
      obstacles text,
      "createdAt" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "UQ_partner_field_report_revision" UNIQUE ("reportId", revision)
    )`);
    await runner.query(`INSERT INTO partner_field_report_revisions ("reportId", revision, "contactsCount", zone, summary, obstacles, "createdAt")
      SELECT id, 1, "contactsCount", zone, summary, obstacles, "updatedAt" FROM partner_field_daily_reports`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE partner_field_report_revisions');
    await runner.query(
      'ALTER TABLE partner_field_daily_reports DROP COLUMN "revisionCount"',
    );
  }
}
