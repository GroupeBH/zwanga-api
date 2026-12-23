import type { Booking } from '../bookings/entities/booking.entity';
import type { TransactionalNotification } from '../notifications/transactional-notification';
import type { Trip } from './entities/trip.entity';

/** Stable event keys survive retries; no delivery promise or sensitive payload. */
export function tripCancellationNotifications(
  trip: Trip,
  bookings: Booking[],
): TransactionalNotification[] {
  return [
    ...bookings.map<TransactionalNotification>((booking) => ({
      eventKey: `trip-cancelled:${trip.id}:booking:${booking.id}`,
      userId: booking.passengerId,
      title: 'Trajet annulé par le conducteur',
      body: 'Le conducteur a annulé le trajet. Votre réservation est annulée ; vous pouvez rechercher un autre trajet.',
      data: {
        type: 'booking_status',
        status: 'cancelled',
        role: 'passenger',
        bookingId: booking.id,
        tripId: trip.id,
      },
    })),
    {
      eventKey: `trip-cancelled:${trip.id}:driver`,
      userId: trip.driverId,
      title: 'Trajet annulé',
      body: 'Votre trajet est annulé. Les réservations encore en attente ou acceptées ont été annulées.',
      data: {
        type: 'trip_cancelled',
        tripId: trip.id,
        role: 'driver',
        status: 'cancelled',
      },
    },
  ];
}
