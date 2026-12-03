import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../../background-jobs/jobs.config';
import { ProfileNameReviewService } from './profile-name-review.service';

@Injectable()
export class ProfileNameReviewScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly review: ProfileNameReviewService,
  ) {}
  @Cron('*/1 * * * *', { waitForCompletion: true })
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config)) await this.review.tick();
  }
}
