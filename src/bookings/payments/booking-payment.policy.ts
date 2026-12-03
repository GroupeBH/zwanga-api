import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  Booking,
  BookingStatus,
  BookingPaymentStatus,
} from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import {
  canPayNearArrival,
  EARLY_PAYMENT_DISTANCE_METERS,
} from '../near-arrival-payment';

export function ensureBookingCanBePaid(booking: Booking): void {
  if (booking.paymentMode === TripPaymentMode.POINTS) {
    throw new BadRequestException(
      'Cette réservation est réglée avec les jetons Zwanga',
    );
  }

  if (
    [
      BookingStatus.CANCELLED,
      BookingStatus.REJECTED,
      BookingStatus.NO_SHOW,
      BookingStatus.BOARDING_UNCERTAIN,
      BookingStatus.EXPIRED,
    ].includes(booking.status)
  ) {
    throw new BadRequestException('Cette réservation ne peut plus être payée');
  }

  if (
    booking.status !== BookingStatus.COMPLETED &&
    !hasBookingBeenDroppedOffForPayment(booking) &&
    !canPayNearArrival(booking)
  ) {
    throw new BadRequestException(
      `Le paiement est disponible à ${EARLY_PAYMENT_DISTANCE_METERS} mètres ou moins de votre destination ou après l’arrivée, lorsque votre position est confirmée.`,
    );
  }

  if (booking.trip?.status === TripStatus.CANCELLED) {
    throw new BadRequestException('Ce trajet ne peut plus être payé');
  }
}

function hasBookingBeenDroppedOffForPayment(booking: Booking): boolean {
  return Boolean(
    booking.status === BookingStatus.COMPLETED ||
    booking.droppedOff ||
    booking.droppedOffConfirmedByPassenger ||
    booking.droppedOffAt ||
    booking.droppedOffConfirmedAt,
  );
}

export function prepareBookingForElectronicPayment(booking: Booking): void {
  if (booking.tokenCashFallbackAt)
    throw new ConflictException('Ce trajet doit être payé en espèces.');
  if (booking.mixedPaymentAt)
    throw new BadRequestException(
      'Les jetons sont déjà réglés. Seul le complément en espèces reste à remettre au conducteur.',
    );
  ensureBookingCanBePaid(booking);

  if (booking.paymentMode === TripPaymentMode.ELECTRONIC) {
    return;
  }

  booking.paymentMode = TripPaymentMode.ELECTRONIC;
  booking.paymentStatus = BookingPaymentStatus.PENDING;
  booking.paymentReference = null;
  booking.paymentTransactionId = null;
  booking.paidAt = null;
}
