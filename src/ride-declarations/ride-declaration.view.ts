import { ForbiddenException } from '@nestjs/common';
import type { Booking } from '../bookings/entities/booking.entity';
import type { Trip } from '../trips/entities/trip.entity';
import { canAcceptArrivalPrompt } from '../bookings/arrival-assistance.policy';
import {
  dropoffDeclarationStatus,
  pickupDeclarationStatus,
  hasRideDispute,
} from './ride-declaration.model';
import { rideConfirmationMode } from './ride-confirmation-mode';

export function rideDeclarationView(
  booking: Booking,
  trip: Trip,
  userId: string,
) {
  const { driverId } = trip;
  if (booking.passengerId !== userId && driverId !== userId)
    throw new ForbiddenException('Cette réservation ne vous appartient pas.');
  const declarations = booking.rideDeclarations ?? {};
  const confirmationMode = rideConfirmationMode(trip, booking);
  return {
    bookingId: booking.id,
    ...(booking.isGuestRide && { isGuestRide: true }),
    tripId: booking.tripId,
    actor: driverId === userId ? 'driver' : 'passenger',
    confirmationMode,
    arrivalAssistance: !booking.isGuestRide && booking.arrivalPrompt
      ? {
          id: booking.arrivalPrompt.id,
          expiresAt: booking.arrivalPrompt.expiresAt,
          canAccept:
            canAcceptArrivalPrompt(booking, trip, Date.now()) &&
            !hasRideDispute(declarations),
        }
      : undefined,
    pickup: {
      status: pickupDeclarationStatus(
        declarations.pickup,
        Boolean(booking.pickedUp || booking.pickedUpAt),
        confirmationMode,
      ),
      driver: declarations.pickup?.driver?.decision,
      passenger: declarations.pickup?.passenger?.decision,
    },
    dropoff: {
      status: dropoffDeclarationStatus(
        declarations.dropoff,
        Boolean(booking.droppedOff || booking.droppedOffAt),
        confirmationMode,
      ),
      driver: declarations.dropoff?.driver?.decision,
      passenger: declarations.dropoff?.passenger?.decision,
    },
  };
}
