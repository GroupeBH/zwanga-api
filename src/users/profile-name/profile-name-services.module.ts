import { Module } from '@nestjs/common';
import { ProfileNameReviewService } from './profile-name-review.service';

/** Shared business providers only: no controller or cron decorator. */
@Module({
  providers: [ProfileNameReviewService],
  exports: [ProfileNameReviewService],
})
export class ProfileNameServicesModule {}
