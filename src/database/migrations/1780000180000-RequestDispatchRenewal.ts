import type { MigrationInterface, QueryRunner } from 'typeorm';
import { limitRideMigration } from './ride-migration-limits';

/** Existing requests keep the original single-invitation policy until a material edit. */
export class RequestDispatchRenewal1780000180000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('ALTER TABLE trip_requests ADD COLUMN "dispatchRenewedAt" timestamptz');
  }

  async down(runner: QueryRunner) {
    await limitRideMigration(runner);
    await runner.query('ALTER TABLE trip_requests DROP COLUMN "dispatchRenewedAt"');
  }
}
