import { GuestRideEvents } from './guest-ride-events';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BookingsService } from '../bookings/bookings.service';
import { RideDeclarationDto } from './ride-declaration.dto';
import { DeclareRideStageService } from './commands/declare-ride-stage.service';
import { RideDeclarationReadsService } from './queries/ride-declaration-reads.service';
import { RideEffectsService } from './ride-effects.service';

/** Stable HTTP/scheduler entry points; decisions and persistence belong to use cases. */
@Injectable()
export class RideDeclarationsService {
  private readonly logger = new Logger(RideDeclarationsService.name);
  constructor(
    private readonly declarations: DeclareRideStageService,
    private readonly reads: RideDeclarationReadsService,
    private readonly effects: RideEffectsService,
    private readonly bookings: BookingsService,
    @Optional() private readonly guestEvents?: GuestRideEvents,
  ) {}

  get(bookingId: string, userId: string) {
    return this.reads.get(bookingId, userId);
  }

  getForTrip(tripId: string, userId: string) {
    return this.reads.getForTrip(tripId, userId);
  }

  async declare(
    bookingId: string,
    userId: string,
    dto: RideDeclarationDto,
    expectedActor?: 'driver' | 'passenger',
  ) {
    const result = await this.declarations.execute(
      bookingId,
      userId,
      dto,
      expectedActor,
    );
    await this.bookings.invalidateManualRideCaches(bookingId).catch(() => {
      this.logger.warn(
        `Ride declaration committed; cache refresh pending for booking ${bookingId}`,
      );
    });
    if (result.isGuestRide && result.actor === 'driver' && result[dto.stage].status === 'confirmed') {
      try {
        this.guestEvents?.confirmed(result.tripId, bookingId, dto.stage);
      } catch {
        this.logger.warn('Guest tracking refresh unavailable after confirmation');
      }
    }
    // Payment/notification work stays durable and asynchronous.
    return result;
  }

  @Cron('*/30 * * * * *')
  repairEffects() {
    return this.effects.repair();
  }
}
