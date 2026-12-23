import { BadRequestException } from '@nestjs/common';
import { Trip, TripStatus } from './entities/trip.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';

export function assertTripDetailsEditable(trip: Pick<Trip, 'status'>): void {
  if (![TripStatus.PENDING, TripStatus.ACTIVE].includes(trip.status)) {
    throw new BadRequestException({
      code: 'TRIP_NOT_EDITABLE',
      message:
        'Un trajet terminé, annulé ou expiré ne peut plus être modifié. Publiez un nouveau trajet.',
    });
  }
}

export function assertTripPublicationWithdrawable(
  trip: Pick<Trip, 'status' | 'startedAt' | 'tripRequestId'>,
): void {
  if (
    trip.tripRequestId ||
    trip.status !== TripStatus.PENDING ||
    trip.startedAt
  ) {
    throw new BadRequestException({
      code: 'TRIP_WITHDRAWAL_NOT_ALLOWED',
      message:
        'Seule une publication non démarrée et sans demande liée peut être retirée. Utilisez le parcours d’annulation ou d’arrêt pour les autres trajets.',
    });
  }
}

export function hasUnfinishedTripPickup(booking: Booking): boolean {
  if (booking.status === BookingStatus.BOARDING_UNCERTAIN) return true;
  const pickedUp =
    booking.pickedUp ||
    booking.pickedUpAt ||
    booking.pickedUpConfirmedByPassenger ||
    booking.pickedUpConfirmedAt;
  const droppedOff =
    booking.status === BookingStatus.COMPLETED ||
    booking.droppedOff ||
    booking.droppedOffAt ||
    booking.droppedOffConfirmedByPassenger ||
    booking.droppedOffConfirmedAt;
  return Boolean(pickedUp && !droppedOff);
}
