import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ProfileNameServicesModule } from './profile-name-services.module';
import { ProfileNameReviewScheduler } from './profile-name-review.scheduler';

@Module({
  imports: [ConfigModule, ProfileNameServicesModule],
  providers: [ProfileNameReviewScheduler],
  exports: [ProfileNameServicesModule],
})
export class ProfileNameModule {}
