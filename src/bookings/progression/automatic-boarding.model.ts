import type { Booking } from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';
import type { DriverTripRevenueSummary } from '../../driver-settlements/driver-settlements.service';
import type { AutomaticRideProgressEvent } from './automatic-ride-progress.model';

export interface AutomaticPickupContext {
  recoveredFromNoShow: boolean;
  wasPickedUp: boolean;
  wasConfirmedByPassenger: boolean;
  detectedAt: Date;
  detectionMethod: string;
}
export type AfterAutomaticPickup = (
  booking: Booking,
  context: AutomaticPickupContext,
) => Promise<void>;
export type AfterAutomaticAbsence = (booking: Booking) => Promise<void>;

/** Explicit per-call bridge to existing settlement/notification orchestration. */
export interface TripDestinationSteps {
  completeDropoff(
    booking: Booking,
    now: Date,
    method: string,
  ): Promise<AutomaticRideProgressEvent | null>;
  markBoardingUncertain(
    booking: Booking,
    trip: Trip,
    now: Date,
  ): Promise<AutomaticRideProgressEvent | null>;
  completePaidRequest(tripId: string): Promise<boolean>;
  afterPublishedCompletion(
    trip: Trip,
  ): Promise<DriverTripRevenueSummary | null>;
}
