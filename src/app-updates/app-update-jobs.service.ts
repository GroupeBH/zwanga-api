import { Injectable } from '@nestjs/common';
import { AppUpdateDispatchService } from './app-update-dispatch.service';
import { InstallationUpdateDispatchService } from './installation-update-dispatch.service';

/** A bounded SQL outbox sweep, shared by BullMQ and the legacy API scheduler.
 * Delivery stays in the notification outbox; Redis never contains push tokens. */
@Injectable()
export class AppUpdateJobsService {
  constructor(
    private readonly users: AppUpdateDispatchService,
    private readonly installations: InstallationUpdateDispatchService,
  ) {}

  async tick(): Promise<void> {
    // Run both audiences even if one needs repair. Failed work is retried by
    // the next sweep; unique SQL event keys make a repeated sweep safe.
    let failed = false;
    for (const run of [
      () => this.users.enqueueUpdates(),
      () => this.installations.enqueue(),
    ]) {
      try {
        const result = await run();
        failed ||= result.state === 'retry_pending';
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error('APP_UPDATE_PREPARATION_PENDING');
  }
}
