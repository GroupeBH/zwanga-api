import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../background-jobs/jobs.config';
import { SafetyAdminSmsService } from './safety-admin-sms.service';

@Injectable()
export class SafetyAdminSmsScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly sms: SafetyAdminSmsService,
  ) {}

  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async scheduledTick() {
    if (!bullJobsEnabled(this.config)) await this.sms.tick();
  }
}
