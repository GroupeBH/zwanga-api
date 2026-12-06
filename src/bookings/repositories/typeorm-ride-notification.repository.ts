import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Booking } from '../entities/booking.entity';
import { User } from '../../users/entities/user.entity';
import { RideNotificationRepository } from './ride-notification.repository';

@Injectable()
export class TypeOrmRideNotificationRepository extends RideNotificationRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {
    super();
  }

  findRecipient(userId: string) {
    return this.users.findOne({
      where: { id: userId },
      select: ['id', 'fcmToken', 'firstName'],
    });
  }

  findPassengerName(userId: string) {
    return this.users.findOne({
      where: { id: userId },
      select: ['firstName', 'lastName'],
    });
  }

  findProximityBooking(bookingId: string) {
    return this.bookings.findOne({
      where: { id: bookingId },
      relations: ['passenger', 'trip', 'trip.driver'],
    });
  }
}
