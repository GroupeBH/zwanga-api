import type { Booking } from '../entities/booking.entity';
import type { User } from '../../users/entities/user.entity';

export type RideNotificationRecipient = Pick<
  User,
  'id' | 'fcmToken' | 'firstName'
>;
export type RidePassengerName = Pick<User, 'firstName' | 'lastName'>;

/** Read-only data access for ride notifications, separate from notification delivery. */
export abstract class RideNotificationRepository {
  abstract findRecipient(
    userId: string,
  ): Promise<RideNotificationRecipient | null>;
  abstract findPassengerName(userId: string): Promise<RidePassengerName | null>;
  abstract findProximityBooking(bookingId: string): Promise<Booking | null>;
}
