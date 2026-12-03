import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { bullJobsEnabled } from '../../background-jobs/jobs.config';
import { KycEvidenceService } from './kyc-evidence.service';

@Injectable()
export class KycEvidenceScheduler {
  constructor(
    private readonly config: ConfigService,
    private readonly evidence: KycEvidenceService,
  ) {}
  @Cron('*/1 * * * *')
  async scheduledTick(): Promise<void> {
    if (!bullJobsEnabled(this.config)) await this.evidence.tick();
  }
}
