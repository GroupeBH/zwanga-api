import type { Booking } from '../entities/booking.entity';

type PaymentPatch = Partial<
  Pick<
    Booking,
    'paymentStatus' | 'paidAt' | 'paymentReference' | 'paymentTransactionId'
  >
>;
export type AutomaticPickupPatch = Pick<
  Booking,
  | 'status'
  | 'pickedUp'
  | 'pickedUpAt'
  | 'pickupDetectionMethod'
  | 'rejectionReason'
> &
  PaymentPatch;
export type AutomaticAbsencePatch = Pick<
  Booking,
  'status' | 'rejectionReason'
> &
  PaymentPatch &
  Partial<
    Pick<
      Booking,
      | 'noShowDetectedAt'
      | 'noShowReason'
      | 'noShowDriverDistanceMeters'
      | 'boardingUncertainDetectedAt'
      | 'boardingUncertainReason'
      | 'boardingUncertainDriverDistanceMeters'
      | 'grossPaymentAmount'
      | 'paymentAmount'
      | 'firstTripSubsidyApplied'
      | 'passengerPaymentRate'
      | 'zwangaSubsidyAmount'
    >
  >;

/** Conditional transitions, not a generic booking CRUD interface. */
export abstract class AutomaticBoardingRepository {
  abstract hasApprovedPassengerKyc(passengerId: string): Promise<boolean>;
  abstract markDriverArrived(bookingId: string, at: Date): Promise<void>;
  abstract confirmPickup(
    booking: Pick<Booking, 'id' | 'tripId' | 'passengerId' | 'numberOfSeats' | 'status' | 'paymentStatus'>,
    patch: AutomaticPickupPatch,
  ): Promise<boolean>;
  abstract markAbsence(
    bookingId: string,
    passengerRecordedAt: Date | null,
    patch: AutomaticAbsencePatch,
  ): Promise<boolean>;
}
