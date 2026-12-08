import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { KycEvidenceServicesModule } from '../../users/kyc-evidence/kyc-evidence-services.module';
import { KycReviewRepository } from './kyc-review.repository';
import { DiditReviewTransport } from './didit-review.transport';
import { KycReviewService } from './kyc-review.service';
@Module({
  imports: [ConfigModule, KycEvidenceServicesModule],
  providers: [KycReviewRepository, DiditReviewTransport, KycReviewService],
  exports: [KycReviewService],
})
export class KycReviewServicesModule {}
