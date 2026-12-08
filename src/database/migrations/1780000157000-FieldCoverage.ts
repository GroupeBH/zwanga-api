import { MigrationInterface, QueryRunner } from 'typeorm';

export class FieldCoverage1780000157000 implements MigrationInterface {
  name = 'FieldCoverage1780000157000';
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`ALTER TABLE partner_members ADD COLUMN coverage jsonb,
      ADD CONSTRAINT partner_member_coverage_valid CHECK (coverage IS NULL OR COALESCE(
        jsonb_typeof(coverage)='object'
        AND jsonb_typeof(coverage->'latitude')='number'
        AND jsonb_typeof(coverage->'longitude')='number'
        AND (coverage->>'latitude')::double precision BETWEEN -90 AND 90
        AND (coverage->>'longitude')::double precision BETWEEN -180 AND 180
        AND coverage->'radiusMeters'='5000'::jsonb, false))`);
  }
  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE partner_members DROP COLUMN coverage');
  }
}
