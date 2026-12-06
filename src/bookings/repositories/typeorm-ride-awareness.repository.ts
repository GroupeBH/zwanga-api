import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { RideAwarenessRepository } from './ride-awareness.repository';

@Injectable()
export class TypeOrmRideAwarenessRepository extends RideAwarenessRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
  ) {
    super();
  }

  findPassengerBooking(
    bookingId: string,
    passengerId: string,
  ): Promise<Booking | null> {
    return this.bookings.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip'],
    });
  }

  async distanceToDestination(
    bookingId: string,
  ): Promise<number | string | null | undefined> {
    // Quote camelCase explicitly: TypeORM cannot substitute identifiers followed by ::.
    const result = await this.bookings
      .createQueryBuilder('booking')
      .select(
        `ST_Distance(
        "booking"."passengerCurrentLocation"::geography,
        "booking"."passengerDestinationPoint"::geography
      )`,
        'distance',
      )
      .where('booking.id = :id', { id: bookingId })
      .getRawOne<{ distance: number | string | null }>();
    return result?.distance;
  }

  async claimDestinationApproach(
    bookingId: string,
    at: Date,
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        passengerDestinationApproachNotifiedAt: IsNull(),
      },
      { passengerDestinationApproachNotifiedAt: at },
    );
    return result.affected === 1;
  }

  async claimDestinationProximity(bookingId: string): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        destinationProximityNotified: false,
      },
      { destinationProximityNotified: true },
    );
    return result.affected === 1;
  }
}
