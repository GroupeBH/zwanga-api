import { Injectable } from '@nestjs/common';
import { KycReviewService } from '../admin/kyc-review/kyc-review.service';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ProfileNameReviewService } from '../users/profile-name/profile-name-review.service';
import type { JobHandlers } from './jobs.catalog';
import { AppUpdateJobsService } from '../app-updates/app-update-jobs.service';
import { OngoingTripExpiryService } from '../trips/ongoing-expiry/ongoing-trip-expiry.service';
import { StoreWorker } from '../store-management/store.worker';
import { SafetyAdminSmsService } from '../safety/safety-admin-sms.service';

/** Explicit composition boundary between BullMQ infrastructure and domain use cases. */
@Injectable()
export class BackgroundJobHandlers {
  constructor(
    private readonly sms: SmsDeliveryService,
    private readonly evidence: KycEvidenceService,
    private readonly profiles: ProfileNameReviewService,
    private readonly updates: AppUpdateJobsService,
    private readonly tripExpiry: OngoingTripExpiryService,
    private readonly kycReview: KycReviewService,
    private readonly stores: StoreWorker,
    private readonly safetySms: SafetyAdminSmsService,
  ) {}

  handlers(): JobHandlers {
    return {
      'sms-marketing-v1': () => this.sms.tick(),
      'kyc-evidence-v1': () => this.evidence.tick(),
      'profile-name-review-v1': () => this.profiles.tick(),
      'app-updates-v1': () => this.updates.tick(),
      'ongoing-trip-expiry-v1': () => this.tripExpiry.tick(),
      'kyc-review-sync-v1': () => this.kycReview.tick(),
      'store-imports-v1': async () => {
        await this.stores.schedule();
        await this.stores.tick('bullmq');
      },
      'safety-admin-sms-v1': () => this.safetySms.tick(),
    };
  }
}
