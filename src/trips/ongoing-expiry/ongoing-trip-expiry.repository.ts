import type { OngoingExpiryCandidate } from './ongoing-trip-expiry.policy';

export abstract class OngoingTripExpiryRepository {
  abstract claim(now: Date): Promise<OngoingExpiryCandidate[]>;
  abstract defer(candidate: OngoingExpiryCandidate, now: Date): Promise<void>;
  abstract expireEmpty(
    candidate: OngoingExpiryCandidate,
    now: Date,
  ): Promise<boolean>;
  abstract expire(
    candidate: OngoingExpiryCandidate,
    roadMeters: number,
    now: Date,
  ): Promise<boolean>;
}
