import type {
  BoardingDetectionState,
  BoardingRejectionReason,
} from '../boarding-detection';
import type { DriverTripRevenueSummary } from '../../driver-settlements/driver-settlements.service';
import type { Booking } from '../entities/booking.entity';

export interface AutomaticRideProgressEvent {
  type:
    | 'driver_near_pickup'
    | 'driver_arrived_pickup'
    | 'parties_nearby'
    | 'passenger_ready_pickup'
    | 'pickup_confirmed'
    | 'passenger_no_show'
    | 'passenger_boarding_uncertain'
    | 'passenger_near_destination'
    | 'dropoff_confirmed'
    | 'driver_near_destination'
    | 'driver_arrived_destination';
  bookingId?: string;
  tripId: string;
  passengerId?: string;
  distanceMeters?: number;
  detectedAt?: string;
  expiresAt?: string;
  pickupWaitSeconds?: number;
  boardingState?: BoardingDetectionState;
  confidenceScore?: number;
  decision?: 'CONFIRM' | 'OBSERVE' | 'REJECT';
  rejectionReason?: BoardingRejectionReason | null;
  noShowReason?: string;
  boardingUncertainReason?: string;
  detectionMethod?: string;
  revenueSummary?: DriverTripRevenueSummary;
}

export interface AutomaticRideProgressResult {
  tripId: string;
  events: AutomaticRideProgressEvent[];
}

export interface AutomaticRideProgressOptions {
  checkProximity?: boolean;
  requireRecordedHistory?: boolean;
}

/** Per-evaluation bridge to domain services and the existing effect orchestration.
 * No mutable singleton callbacks, SQL manager or dependency back to that facade.
 */
export interface AutomaticRideProgressSteps {
  checkAndNotifyDestinationProximity(booking: Booking): Promise<void>;
  detectPickupAwarenessEvents(booking: Booking): AutomaticRideProgressEvent[];
  tryConfirmAutomaticPickup(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null>;
  tryConfirmAutomaticNoShow(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null>;
  detectPassengerDestinationAwarenessEvent(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null>;
  tryConfirmAutomaticDropoff(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null>;
  tryCompleteTripAtDestination(
    tripId: string,
    bookings: Booking[],
  ): Promise<AutomaticRideProgressEvent[]>;
}

/** Existing settlement/notification/cache chain runs only after a successful write. */
export type AfterAutomaticDropoff = (booking: Booking) => Promise<Booking>;
