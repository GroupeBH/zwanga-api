import type { RideStage } from '../ride-declaration.model';

export interface PendingRideEffects {
  id: string;
  rideEffectsPending: RideStage[];
}
export interface ClaimedRideEffects extends PendingRideEffects {
  rideEffectsVersion: number;
}

/** Durable post-commit work, separate from ride decisions and financial effects. */
export abstract class RideEffectsRepository {
  abstract findDue(now: Date): Promise<PendingRideEffects[]>;
  abstract claim(
    bookingId: string,
    now: Date,
    leaseUntil: Date,
  ): Promise<boolean>;
  abstract readClaim(
    bookingId: string,
    leaseUntil: Date,
  ): Promise<ClaimedRideEffects | null>;
  abstract acknowledge(
    bookingId: string,
    version: number,
    leaseUntil: Date,
  ): Promise<boolean>;
  abstract reschedule(bookingId: string, leaseUntil: Date): Promise<void>;
}
