import type { TransactionalNotification } from '../notifications/transactional-notification';
import type { Booking } from './entities/booking.entity';
import type { Trip } from '../trips/entities/trip.entity';

/** One durable event per recipient; no phone, token or financial promise in payloads. */
export function adminBookingCancellationNotifications(
  booking: Booking,
  trip: Trip,
  adminId: string,
): TransactionalNotification[] {
  const route = `${trip.departureLocation} → ${trip.arrivalLocation}`;
  return [
    { role: 'passenger', userId: booking.passengerId,
      body: `Un administrateur a retiré votre réservation du trajet ${route}. Vous ne participez plus à ce trajet.` },
    { role: 'driver', userId: trip.driverId,
      body: `Un administrateur a retiré une réservation de ${booking.numberOfSeats} place(s) de votre trajet ${route}. Consultez la liste des passagers mise à jour.` },
  ].map(({ role, userId, body }) => ({
    eventKey: `booking:${booking.id}:admin-cancelled:${role}`,
    userId,
    title: 'Réservation retirée par un administrateur',
    body,
    data: { type: 'booking_status', status: 'cancelled', role,
      bookingId: booking.id, tripId: trip.id, cancelledBy: 'admin', adminId },
  }));
}
