import { MigrationInterface, QueryRunner } from 'typeorm';

export class DriverProfessionalCards1780000159000 implements MigrationInterface {
  name = 'DriverProfessionalCards1780000159000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE driver_professional_cards (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" uuid NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      "firstName" varchar(80) NOT NULL, "lastName" varchar(80) NOT NULL,
      photo text, status varchar(10) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','REVOKED')),
      "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
      "updatedBy" uuid REFERENCES users(id) ON DELETE SET NULL,
      CHECK (length(trim("firstName")) > 0 AND length(trim("lastName")) > 0),
      CHECK (status <> 'ACTIVE' OR COALESCE(length(trim(photo)) > 0, false))
    )`);
  }
  async down(runner: QueryRunner): Promise<void> { await runner.query('DROP TABLE driver_professional_cards'); }
}
