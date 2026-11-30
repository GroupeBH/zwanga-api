import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProfileNameReview1780000151000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    const own = !runner.isTransactionActive;
    if (own) await runner.startTransaction();
    try {
      const [settings] =
        await runner.query(`SELECT current_setting('lock_timeout') AS lock_timeout,
        current_setting('statement_timeout') AS statement_timeout`);
      await runner.query(
        "SELECT set_config('lock_timeout','3s',true), set_config('statement_timeout','30s',true)",
      );
      await runner.query(`ALTER TABLE public.users
        ADD COLUMN IF NOT EXISTS "profileNameNextCheckAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ADD COLUMN IF NOT EXISTS "profileNameReminderAt" timestamptz,
        ADD COLUMN IF NOT EXISTS "profileNameReminderCount" smallint NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS "profileNameReminderFingerprint" text`);
      await runner.query(`CREATE INDEX IF NOT EXISTS "IDX_users_profile_name_review_due"
        ON public.users ("profileNameNextCheckAt",id)
        WHERE "isActive"=true AND "deletedAt" IS NULL AND status IN ('active','pending_kyc')
          AND role IN ('driver','passenger')`);
      await runner.query(
        "SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",
        [settings.lock_timeout, settings.statement_timeout],
      );
      if (own) await runner.commitTransaction();
    } catch (error) {
      if (own && runner.isTransactionActive) await runner.rollbackTransaction();
      throw error;
    }
  }
  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Disable profile name review first; preserve reminder history to prevent duplicate pushes.',
      ),
    );
  }
}
