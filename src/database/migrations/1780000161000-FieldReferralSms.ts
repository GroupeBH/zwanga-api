import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SMS d'un agent terrain à ses filleuls : une campagne `field` de la chaîne SMS existante
 * (désinscriptions, plafond de fréquence, budget global, plage horaire), rattachée à son espace.
 */
export class FieldReferralSms1780000161000 implements MigrationInterface {
  name = 'FieldReferralSms1780000161000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE sms_campaigns
      ADD COLUMN kind text NOT NULL DEFAULT 'admin' CHECK (kind IN ('admin','field')),
      ADD COLUMN "organizationId" uuid REFERENCES partner_organizations(id) ON DELETE RESTRICT,
      ADD CONSTRAINT "CHK_sms_campaigns_field_organization" CHECK ((kind='field') = ("organizationId" IS NOT NULL))`);
    // Quota journalier par agent et historique de ses envois.
    await runner.query(
      `CREATE INDEX "IDX_sms_campaigns_field_sender" ON sms_campaigns ("createdById","createdAt" DESC) WHERE kind='field'`,
    );
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX "IDX_sms_campaigns_field_sender"');
    await runner.query(`ALTER TABLE sms_campaigns DROP CONSTRAINT "CHK_sms_campaigns_field_organization",
      DROP COLUMN "organizationId", DROP COLUMN kind`);
  }
}
