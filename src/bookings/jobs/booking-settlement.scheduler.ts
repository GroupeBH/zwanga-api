import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BookingsService } from '../bookings.service';

/** Existing API-owned financial repair; deliberately not migrated to a BullMQ queue. */
@Injectable()
export class BookingSettlementScheduler {
  constructor(private readonly bookings: BookingsService) {}
  @Cron('*/5 * * * *')
  async reconcile(): Promise<void> {
    await this.bookings.reconcileTokenTripSettlements();
  }
}
