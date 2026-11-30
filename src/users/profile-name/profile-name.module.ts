import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ProfileNameReviewService } from './profile-name-review.service';

@Module({
  imports: [ConfigModule],
  providers: [ProfileNameReviewService],
  exports: [ProfileNameReviewService],
})
export class ProfileNameModule {}
