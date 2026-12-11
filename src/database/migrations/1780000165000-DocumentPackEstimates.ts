import { MigrationInterface, QueryRunner } from 'typeorm';

export class DocumentPackEstimates1780000165000 implements MigrationInterface {
  name = 'DocumentPackEstimates1780000165000';
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`ALTER TABLE pro_service_offerings ADD COLUMN "documentPackConfig" jsonb NULL`);
  }
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE pro_service_offerings DROP COLUMN "documentPackConfig"`);
  }
}
