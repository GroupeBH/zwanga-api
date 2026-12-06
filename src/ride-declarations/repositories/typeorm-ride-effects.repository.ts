import { Injectable } from '@nestjs/common';
import { DataSource, Equal, LessThanOrEqual, Raw } from 'typeorm';
import { Booking } from '../../bookings/entities/booking.entity';
import { RideEffectsRepository } from './ride-effects.repository';

@Injectable()
export class TypeOrmRideEffectsRepository extends RideEffectsRepository {
  constructor(private readonly db: DataSource) {
    super();
  }

  findDue(now: Date) {
    return this.db.getRepository(Booking).find({
      select: { id: true, rideEffectsPending: true, rideEffectsRetryAt: true },
      where: {
        rideEffectsPending: Raw(
          (column) => `jsonb_array_length(${column}) > 0`,
        ),
        rideEffectsRetryAt: LessThanOrEqual(now),
      },
      order: { rideEffectsRetryAt: 'ASC' },
      take: 20,
    });
  }

  async claim(bookingId: string, now: Date, leaseUntil: Date) {
    const claim = await this.db.getRepository(Booking).update(
      {
        id: bookingId,
        rideEffectsPending: Raw(
          (column) => `jsonb_array_length(${column}) > 0`,
        ),
        rideEffectsRetryAt: LessThanOrEqual(now),
      },
      { rideEffectsRetryAt: leaseUntil },
    );
    return claim.affected === 1;
  }

  readClaim(bookingId: string, leaseUntil: Date) {
    return this.db.getRepository(Booking).findOne({
      select: { id: true, rideEffectsVersion: true, rideEffectsPending: true },
      where: { id: bookingId, rideEffectsRetryAt: Equal(leaseUntil) },
    });
  }

  async acknowledge(bookingId: string, version: number, leaseUntil: Date) {
    const cleared = await this.db.getRepository(Booking).update(
      {
        id: bookingId,
        rideEffectsVersion: version,
        rideEffectsRetryAt: Equal(leaseUntil),
      },
      { rideEffectsPending: [], rideEffectsRetryAt: null },
    );
    return cleared.affected === 1;
  }

  async reschedule(bookingId: string, leaseUntil: Date): Promise<void> {
    await this.db.getRepository(Booking).update(
      {
        id: bookingId,
        rideEffectsRetryAt: Equal(leaseUntil),
      },
      { rideEffectsRetryAt: new Date() },
    );
  }
}
