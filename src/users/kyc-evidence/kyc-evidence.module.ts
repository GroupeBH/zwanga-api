import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { KycEvidenceScheduler } from './kyc-evidence.scheduler';
import { KycEvidenceController } from './kyc-evidence.controller';
import { KycEvidenceServicesModule } from './kyc-evidence-services.module';

@Module({
  imports: [ConfigModule, KycEvidenceServicesModule],
  providers: [KycEvidenceScheduler],
  controllers: [KycEvidenceController],
  exports: [KycEvidenceServicesModule],
})
export class KycEvidenceModule {}
