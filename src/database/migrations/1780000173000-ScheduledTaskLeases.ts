import { MigrationInterface, QueryRunner } from 'typeorm';

export class ScheduledTaskLeases1780000173000 implements MigrationInterface {
  name = 'ScheduledTaskLeases1780000173000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`CREATE TABLE scheduled_task_leases (
      name varchar(80) PRIMARY KEY,
      slot bigint NOT NULL,
      owner uuid,
      "leaseUntil" timestamptz NOT NULL,
      "startedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
      "finishedAt" timestamptz,
      outcome varchar(10) NOT NULL CHECK(outcome IN ('running','success','failed'))
    )`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE scheduled_task_leases');
  }
}
