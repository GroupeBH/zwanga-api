import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../background-jobs/jobs.config';
import { AppUpdateJobsService } from './app-update-jobs.service';

@Injectable()
export class AppUpdateScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly jobs: AppUpdateJobsService,
  ) {}

  @Cron('*/30 * * * * *', { waitForCompletion: true })
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config)) await this.jobs.tick();
  }
}
