import { Module } from '@nestjs/common';
import { TransactionalNotificationsSubscriber } from '../notifications/transactional-notifications.subscriber';
import { KycReviewServicesModule } from '../admin/kyc-review/kyc-review-services.module';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '../config/config.module';
import type { WorkerRuntimeConfiguration } from '../config/runtime.config';
import { buildTypeOrmModuleOptions } from '../database/typeorm-options';
import { SmsMarketingServicesModule } from '../sms-marketing/sms-marketing-services.module';
import { KycEvidenceServicesModule } from '../users/kyc-evidence/kyc-evidence-services.module';
import { ProfileNameServicesModule } from '../users/profile-name/profile-name-services.module';
import { BackgroundJobHandlers } from './jobs.handlers';
import { AppUpdateJobsModule } from '../app-updates/app-update-jobs.module';
import { OngoingTripExpiryModule } from '../trips/ongoing-expiry/ongoing-trip-expiry.module';
import { StoreJobsModule } from '../store-management/store-jobs.module';
import { SafetyAdminSmsModule } from '../safety/safety-admin-sms.module';

// No AppModule, ScheduleModule, HTTP business controllers, gateways or financial crons.
@Module({
  imports: [
    ConfigModule.forRoot('worker'),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildTypeOrmModuleOptions({
          get: <T>(name: string): T | undefined => {
            if (name === 'TYPEORM_SYNCHRONIZE') return 'false' as T;
            if (name === 'DATABASE_POOL_MAX')
              return String(config.getOrThrow<WorkerRuntimeConfiguration>('runtime').database.poolMax) as T;
            return config.get<T>(name);
          },
        }),
    }),
    SmsMarketingServicesModule,
    KycEvidenceServicesModule,
    KycReviewServicesModule,
    ProfileNameServicesModule,
    AppUpdateJobsModule,
    OngoingTripExpiryModule,
    StoreJobsModule,
    SafetyAdminSmsModule,
  ],
  providers: [BackgroundJobHandlers, TransactionalNotificationsSubscriber],
})
export class WorkerModule {}
