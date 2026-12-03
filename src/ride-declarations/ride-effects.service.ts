import { Injectable, Logger } from '@nestjs/common';
import { BookingsService } from '../bookings/bookings.service';
import { RideEffectsRepository } from './repositories/ride-effects.repository';

@Injectable()
export class RideEffectsService {
  private readonly logger = new Logger(RideEffectsService.name);
  private repairing = false;
  constructor(
    private readonly repository: RideEffectsRepository,
    private readonly bookings: BookingsService,
  ) {}

  async repair(): Promise<void> {
    if (this.repairing) return;
    this.repairing = true;
    try {
      const candidates = await this.repository.findDue(new Date());
      for (const candidate of candidates) {
        if (!candidate.rideEffectsPending?.length) continue;
        const leaseUntil = new Date(Date.now() + 120_000);
        if (
          !(await this.repository.claim(candidate.id, new Date(), leaseUntil))
        )
          continue;
        try {
          // Re-read AFTER claiming. A concurrent declaration may have added work.
          const claimed = await this.repository.readClaim(
            candidate.id,
            leaseUntil,
          );
          if (!claimed) continue;
          for (const stage of claimed.rideEffectsPending) {
            // No open SQL transaction/row lock while contacting external services.
            await this.bookings.finishManualRideEffects(candidate.id, stage);
          }
          if (
            !(await this.repository.acknowledge(
              candidate.id,
              claimed.rideEffectsVersion,
              leaseUntil,
            ))
          ) {
            // Never clear a newer declaration, or release a replacement worker's lease.
            await this.repository.reschedule(candidate.id, leaseUntil);
          }
        } catch {
          this.logger.warn(
            `Manual ride follow-up pending for booking ${candidate.id}`,
          );
        }
      }
    } finally {
      this.repairing = false;
    }
  }
}
