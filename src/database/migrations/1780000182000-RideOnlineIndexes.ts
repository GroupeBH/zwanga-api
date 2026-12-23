import type { MigrationInterface, QueryRunner } from 'typeorm';

const indexes = [
  ['IDX_guest_request_trip', 'trip_requests', '("tripId", "passengerId") WHERE "isGuestRide" AND "deletedAt" IS NULL'],
  ['guest_ride_pickups', 'bookings', '("pickedUpAt") WHERE "isGuestRide" AND "pickedUp"'],
  ['rescue_recent_stops', 'driver_trip_interruption_confirmations', `("passengerId","decisionAt") WHERE decision='stop'`],
  ['IDX_notifications_rescue_support', 'notifications', `("createdAt","userId") WHERE data->>'type'='rescue_support_alert'`],
] as const;

export class RideOnlineIndexes1780000182000 implements MigrationInterface {
  transaction = false;

  up(runner: QueryRunner) { return this.change(runner, true); }
  down(runner: QueryRunner) { return this.change(runner, false); }

  private async change(runner: QueryRunner, create: boolean) {
    if (runner.isTransactionActive) throw new Error('Concurrent indexes require migration mode each');
    const [prior] = await runner.query(
      "SELECT current_setting('lock_timeout') AS locks, current_setting('statement_timeout') AS statements",
    );
    try {
      await runner.query("SELECT set_config('lock_timeout','3s',false), set_config('statement_timeout','5min',false)");
      for (const [name, table, definition] of indexes) {
        const index = `"${name}"`;
        const [existing] = await runner.query(
          'SELECT indisvalid, indrelid=to_regclass($2) AS owned FROM pg_index WHERE indexrelid=to_regclass($1)',
          [index, table],
        );
        if (existing && !existing.owned) throw new Error(`Unexpected table for ${name}`);
        // A cancelled concurrent build can leave an invalid index with the same name.
        if (existing && (!create || !existing.indisvalid))
          await runner.query(`DROP INDEX CONCURRENTLY IF EXISTS ${index}`);
        if (create && !existing?.indisvalid)
          await runner.query(`CREATE INDEX CONCURRENTLY ${index} ON ${table} ${definition}`);
      }
    } finally {
      await runner.query("SELECT set_config('lock_timeout',$1,false), set_config('statement_timeout',$2,false)",
        [prior.locks, prior.statements]);
    }
  }
}
