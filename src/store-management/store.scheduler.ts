import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../background-jobs/jobs.config';
import { StoreWorker } from './store.worker';

/** API fallback only; SQL leases/idempotency also protect mixed-version rollouts. */
@Injectable()
export class StoreScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly worker: StoreWorker,
  ) {}

  @Cron('*/30 * * * * *', { timeZone: 'UTC', waitForCompletion: true })
  async tick() {
    if (bullJobsEnabled(this.config)) return;
    await this.worker.schedule();
    await this.worker.tick();
  }
}
