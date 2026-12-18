import type { EntityManager } from 'typeorm';
import type { Notification } from './entities/notification.entity';

/** A delayed cancellation must not announce that a newer stop or a finished ride continues. */
export async function isPassengerStopCancellationDeliverable(manager: EntityManager, notification: Notification): Promise<boolean> {
  const { bookingId, tripId, requestId } = notification.data ?? {};
  if (!notification.userId || !bookingId || !tripId || !requestId) return false;
  const rows = await manager.query<unknown[]>(`SELECT 1
    FROM passenger_trip_interruption_requests r
    JOIN bookings b ON b.id = r."bookingId"
    JOIN trips t ON t.id = b."tripId"
    WHERE r.id::text = $1 AND r.status = 'cancelled'
      AND b.id::text = $2 AND t.id::text = $3 AND t."driverId"::text = $4
      AND b.status = 'accepted' AND t.status = 'ongoing'
      AND NOT b."droppedOff" AND NOT b."droppedOffConfirmedByPassenger"
      AND NOT EXISTS (SELECT 1 FROM passenger_trip_interruption_requests newer
        WHERE newer."bookingId" = b.id AND newer.id <> r.id AND newer."createdAt" >= r."createdAt")`,
    [requestId, bookingId, tripId, notification.userId]);
  return rows.length > 0;
}
