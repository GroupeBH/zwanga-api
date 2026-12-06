import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../background-jobs/jobs.config';
import { SmsMarketingConfig } from './sms.config';
import { SmsDeliveryService } from './sms.delivery';

/** API-only fallback. BullMQ and this adapter invoke the same SQL-backed use case. */
@Injectable()
export class SmsDeliveryScheduler {
  constructor(
    private readonly config: SmsMarketingConfig,
    private readonly delivery: SmsDeliveryService,
  ) {}
  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config.env)) await this.delivery.tick();
  }
}
