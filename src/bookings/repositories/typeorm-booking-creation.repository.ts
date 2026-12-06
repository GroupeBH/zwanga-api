import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Not, Repository } from 'typeorm';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { lockAvailableAccounts } from '../../users/account-availability';
import { withBookableTrip } from '../bookable-trip-transaction';
import { RELEASED_SUBSIDY_STATUSES } from '../booking-subsidy.policy';
import { resetFirstTripSubsidyReservation } from '../booking-fare.policy';
import {
  BookingCreationRepository,
  BookingCreationTransaction,
} from './booking-creation.repository';

/** Compatibility bridge for existing request/offer orchestration, never an HTTP DTO.
 * Kept in the TypeORM adapter, not exposed to the creation command. */
export interface TransactionalBookingSelection {
  lockRequest(manager: EntityManager): Promise<void>;
  validate(manager: EntityManager, trip: Trip): Promise<void>;
  selected(manager: EntityManager, booking: Booking): Promise<void>;
}

@Injectable()
export class TypeOrmBookingCreationRepository extends BookingCreationRepository {
  private readonly logger = new Logger(TypeOrmBookingCreationRepository.name);
  private selection?: TransactionalBookingSelection;
  get preAccepted(): boolean {
    return Boolean(this.selection);
  }

  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Trip) private readonly trips: Repository<Trip>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {
    super();
  }

  /** Per-call adapter using the SAME repositories/pool, never mutating the singleton. */
  forSelection(
    selection: TransactionalBookingSelection,
  ): BookingCreationRepository {
    const scoped = new TypeOrmBookingCreationRepository(
      this.bookings,
      this.trips,
      this.users,
    );
    scoped.selection = selection;
    return scoped;
  }

  findTrip(tripId: string) {
    return this.trips.findOne({
      where: { id: tripId },
      relations: ['bookings', 'driver'],
    });
  }
  findActiveBooking(tripId: string, passengerId: string) {
    return this.bookings.findOne({
      where: {
        tripId,
        passengerId,
        status: In([BookingStatus.PENDING, BookingStatus.ACCEPTED]),
      },
    });
  }
  hasApprovedPassengerKyc(passengerId: string) {
    return this.approvedKyc(this.users, passengerId);
  }
  private async approvedKyc(users: Repository<User>, passengerId: string) {
    const passenger = await users.findOne({
      where: { id: passengerId },
      relations: ['kycDocuments'],
    });
    return Boolean(
      passenger?.kycDocuments?.some(
        (document) => document.status === KycStatus.APPROVED,
      ),
    );
  }
  async hasCompletedRide(booking: Booking): Promise<boolean> {
    const where = {
      passengerId: booking.passengerId,
      ...(booking.id ? { id: Not(booking.id) } : {}),
    };
    return (
      (await this.bookings.count({
        where: [
          { ...where, status: BookingStatus.COMPLETED },
          { ...where, droppedOff: true },
          { ...where, droppedOffConfirmedByPassenger: true },
          { ...where, paymentStatus: BookingPaymentStatus.SUCCEEDED },
        ],
      })) > 0
    );
  }
  async hasOtherSubsidyReservation(booking: Booking): Promise<boolean> {
    return (
      (await this.bookings.count({
        where: {
          passengerId: booking.passengerId,
          ...(booking.id ? { id: Not(booking.id) } : {}),
          firstTripSubsidyApplied: true,
          status: Not(In(RELEASED_SUBSIDY_STATUSES)),
        },
      })) > 0
    );
  }
  newBooking(values: Partial<Booking>): Booking {
    return this.bookings.create(values);
  }

  withBookableTrip(
    snapshot: Trip,
    passengerId: string,
    seats: number,
    work: (transaction: BookingCreationTransaction) => Promise<Booking>,
  ): Promise<Booking> {
    return withBookableTrip(
      this.trips,
      snapshot.id,
      seats,
      async (manager, trip) =>
        work({
          trip,
          hasActiveBooking: async () =>
            Boolean(
              await manager.findOne(Booking, {
                where: {
                  tripId: trip.id,
                  passengerId,
                  status: In([BookingStatus.PENDING, BookingStatus.ACCEPTED]),
                },
              }),
            ),
          hasApprovedPassengerKyc: () =>
            this.approvedKyc(manager.getRepository(User), passengerId),
          acceptedSeatCount: async () => {
            const result = await manager
              .getRepository(Booking)
              .createQueryBuilder('booking')
              .select('COALESCE(SUM(booking.numberOfSeats), 0)', 'seats')
              .where('booking.tripId = :tripId', { tripId: trip.id })
              .andWhere('booking.status = :status', {
                status: BookingStatus.ACCEPTED,
              })
              .getRawOne<{ seats: string | number | null }>();
            return Number(result?.seats ?? 0);
          },
          setAvailableSeats: async (availableSeats) => {
            await manager.update(Trip, trip.id, { availableSeats });
          },
          validateSelection: async () => {
            await this.selection?.validate(manager, trip);
          },
          saveBooking: (booking) =>
            this.saveWithSubsidyFallback(manager, booking, trip),
          selected: async (booking) => {
            await this.selection?.selected(manager, booking);
          },
        }),
      async (manager) => {
        await lockAvailableAccounts(manager, [passengerId, snapshot.driverId]);
        await this.selection?.lockRequest(manager);
      },
    );
  }

  private async saveWithSubsidyFallback(
    manager: EntityManager,
    booking: Booking,
    trip: Trip,
  ): Promise<Booking> {
    try {
      // A savepoint prevents a uniqueness conflict from aborting the parent transaction.
      return await (booking.firstTripSubsidyApplied
        ? manager.transaction((inner) => inner.save(booking))
        : manager.save(booking));
    } catch (error) {
      if (
        !booking.firstTripSubsidyApplied ||
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        error.code !== '23505'
      )
        throw error;
      this.logger.warn(
        `First-trip subsidy race detected for passenger ${booking.passengerId}; booking will use the full fare`,
      );
      resetFirstTripSubsidyReservation(booking, trip);
      return manager.save(booking);
    }
  }
}
