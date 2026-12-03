import { Injectable } from '@nestjs/common';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ProfileNameReviewService } from '../users/profile-name/profile-name-review.service';
import type { JobHandlers } from './jobs.catalog';
import { AppUpdateJobsService } from '../app-updates/app-update-jobs.service';

/** Explicit composition boundary between BullMQ infrastructure and domain use cases. */
@Injectable()
export class BackgroundJobHandlers {
  constructor(
    private readonly sms: SmsDeliveryService,
    private readonly evidence: KycEvidenceService,
    private readonly profiles: ProfileNameReviewService,
    private readonly updates: AppUpdateJobsService,
  ) {}

  handlers(): JobHandlers {
    return {
      'sms-marketing-v1': () => this.sms.tick(),
      'kyc-evidence-v1': () => this.evidence.tick(),
      'profile-name-review-v1': () => this.profiles.tick(),
      'app-updates-v1': () => this.updates.tick(),
    };
  }
}
