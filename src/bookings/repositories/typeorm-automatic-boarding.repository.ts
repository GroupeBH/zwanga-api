import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Equal, In, IsNull, Raw, Repository } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { NO_RIDE_DISPUTE_SQL } from '../../ride-declarations/ride-declaration.policy';
import {
  AutomaticAbsencePatch,
  AutomaticBoardingRepository,
  AutomaticPickupPatch,
} from './automatic-boarding.repository';

@Injectable()
export class TypeOrmAutomaticBoardingRepository extends AutomaticBoardingRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {
    super();
  }

  async hasApprovedPassengerKyc(passengerId: string): Promise<boolean> {
    const passenger = await this.users.findOne({
      where: { id: passengerId },
      relations: ['kycDocuments'],
    });
    return Boolean(
      passenger?.kycDocuments?.some(
        (document) => document.status === KycStatus.APPROVED,
      ),
    );
  }

  async markDriverArrived(bookingId: string, at: Date): Promise<void> {
    await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        driverPickupArrivedAt: IsNull(),
      },
      { driverPickupArrivedAt: at },
    );
  }

  async confirmPickup(
    bookingId: string,
    patch: AutomaticPickupPatch,
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: In([BookingStatus.ACCEPTED, BookingStatus.NO_SHOW]),
        pickedUp: false,
        rideDeclarations: Raw(NO_RIDE_DISPUTE_SQL),
      },
      patch,
    );
    return result.affected === 1;
  }

  async markAbsence(
    bookingId: string,
    passengerRecordedAt: Date | null,
    patch: AutomaticAbsencePatch,
  ): Promise<boolean> {
    const result = await this.bookings.update(
      {
        id: bookingId,
        status: BookingStatus.ACCEPTED,
        pickedUp: false,
        passengerLastLocationUpdateAt: passengerRecordedAt
          ? Equal(passengerRecordedAt)
          : IsNull(),
        rideDeclarations: Raw(
          (column) =>
            `${NO_RIDE_DISPUTE_SQL(column)} AND NOT (${column} ? 'pickup')`,
        ),
      },
      patch,
    );
    return result.affected === 1;
  }
}
