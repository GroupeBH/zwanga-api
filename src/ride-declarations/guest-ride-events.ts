import { Injectable } from '@nestjs/common';
import type { RideStage } from './ride-declaration.model';

// Transport hint only. REST remains authoritative after a lost connection or a replay.
@Injectable()
export class GuestRideEvents {
  private listener?: (tripId: string, bookingId: string, stage: RideStage) => void;

  listen(listener: NonNullable<GuestRideEvents['listener']>) {
    this.listener = listener;
    return () => { if (this.listener === listener) this.listener = undefined; };
  }

  confirmed(tripId: string, bookingId: string, stage: RideStage) {
    this.listener?.(tripId, bookingId, stage);
  }
}
