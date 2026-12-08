import { MigrationInterface, QueryRunner } from 'typeorm';

export class FieldPerformanceBonuses1780000160000 implements MigrationInterface {
  name = 'FieldPerformanceBonuses1780000160000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE partner_field_bonuses (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      period varchar(7) NOT NULL UNIQUE CHECK (period ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
      "userId" uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      "amountTokens" numeric(14,2) NOT NULL CHECK ("amountTokens">0),
      note text NOT NULL CHECK (length(trim(note)) BETWEEN 10 AND 500),
      "scoreSnapshot" integer NOT NULL CHECK ("scoreSnapshot">0),
      "activeDriversSnapshot" integer NOT NULL CHECK ("activeDriversSnapshot">=0),
      "winnerName" text NOT NULL,
      "issuedBy" uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    )`);
    await runner.query('CREATE INDEX "IDX_field_bonuses_user_period" ON partner_field_bonuses ("userId",period)');
    await runner.query('CREATE INDEX "IDX_field_rewards_referrer_date" ON referral_rewards ("referrerUserId","createdAt")');
    await runner.query(`CREATE INDEX "IDX_field_trips_driver_completed" ON trips ("driverId","completedAt") WHERE status='completed'`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_field_bonus_ledger" ON referral_ledger_entries ("sourceEntityId") WHERE type='field_performance_bonus'`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX "UQ_field_bonus_ledger"');
    await runner.query('DROP INDEX "IDX_field_trips_driver_completed"');
    await runner.query('DROP INDEX "IDX_field_rewards_referrer_date"');
    await runner.query('DROP TABLE partner_field_bonuses');
  }
}
