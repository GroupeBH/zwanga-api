import { Module } from '@nestjs/common';
import { KycEvidenceController } from './kyc-evidence.controller';
import { KycEvidenceServicesModule } from './kyc-evidence-services.module';

@Module({
  imports: [KycEvidenceServicesModule],
  controllers: [KycEvidenceController],
  exports: [KycEvidenceServicesModule],
})
export class KycEvidenceModule {}
