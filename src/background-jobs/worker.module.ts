import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '../config/config.module';
import { buildTypeOrmModuleOptions } from '../database/typeorm-options';
import { SmsMarketingServicesModule } from '../sms-marketing/sms-marketing-services.module';
import { KycEvidenceServicesModule } from '../users/kyc-evidence/kyc-evidence-services.module';
import { ProfileNameModule } from '../users/profile-name/profile-name.module';

// No AppModule, ScheduleModule, HTTP business controllers, gateways or financial crons.
@Module({
  imports: [
    ConfigModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        buildTypeOrmModuleOptions({
          get: <T>(name: string): T | undefined => {
            if (name === 'TYPEORM_SYNCHRONIZE') return 'false' as T;
            if (name === 'DATABASE_POOL_MAX') return '3' as T;
            return config.get<T>(name);
          },
        }),
    }),
    SmsMarketingServicesModule,
    KycEvidenceServicesModule,
    ProfileNameModule,
  ],
})
export class WorkerModule {}
