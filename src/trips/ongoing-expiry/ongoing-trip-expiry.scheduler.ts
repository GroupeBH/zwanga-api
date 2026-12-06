import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../../background-jobs/jobs.config';
import { OngoingTripExpiryService } from './ongoing-trip-expiry.service';

@Injectable()
export class OngoingTripExpiryScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly expiry: OngoingTripExpiryService,
  ) {}
  @Cron('*/5 * * * *', { waitForCompletion: true })
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config)) await this.expiry.tick();
  }
}
