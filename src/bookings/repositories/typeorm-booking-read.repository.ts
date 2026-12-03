import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Booking } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import {
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
  TripInterruptionStatus,
} from '../../trips/entities/trip-interruption.entity';
import { activeBookingWhere } from '../../common/activity-read-policy';
import { orderHistory, type HistoryPageQuery } from '../../common/history-page';
import { selectBookingHistory } from '../booking-history';
import {
  BookingReadRepository,
  type BookingHistoryPage,
} from './booking-read.repository';

/** Read projections may join other domains; their mutations stay with their owners. */
@Injectable()
export class TypeOrmBookingReadRepository extends BookingReadRepository {
  constructor(
    @InjectRepository(Booking) private readonly bookings: Repository<Booking>,
    @InjectRepository(Trip) private readonly trips: Repository<Trip>,
    @InjectRepository(PassengerTripInterruptionRequest)
    private readonly passengerInterruptions: Repository<PassengerTripInterruptionRequest>,
    @InjectRepository(DriverTripInterruptionRequest)
    private readonly driverInterruptions: Repository<DriverTripInterruptionRequest>,
  ) {
    super();
  }

  async passengerHistory(
    passengerId: string,
    options: HistoryPageQuery,
  ): Promise<BookingHistoryPage> {
    const page = await selectBookingHistory(
      this.bookings,
      passengerId,
      options,
    );
    if (!page.ids.length) return { data: [], nextCursor: page.nextCursor };
    const records = await this.bookings.find({
      where: { passengerId, id: In(page.ids) },
      relations: ['trip', 'trip.driver', 'trip.vehicle'],
    });
    await this.attachInterruptions(records);
    return {
      data: orderHistory(page.ids, records),
      nextCursor: page.nextCursor,
    };
  }

  async passengerTrip(passengerId: string, tripId: string): Promise<Booking[]> {
    const records = await this.bookings.find({
      where: { passengerId, tripId },
      relations: ['trip', 'trip.driver', 'trip.vehicle'],
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    await this.attachInterruptions(records);
    return records;
  }

  async passengerBookings(
    passengerId: string,
    activityOnly: boolean,
  ): Promise<Booking[]> {
    const records = await this.bookings.find({
      where: activityOnly ? activeBookingWhere(passengerId) : { passengerId },
      relations: ['trip', 'trip.driver', 'trip.vehicle'],
      order: { createdAt: 'DESC' },
    });
    await this.attachInterruptions(records);
    return records;
  }

  async driverOwnsTrip(tripId: string, driverId: string): Promise<boolean> {
    if (!driverId) return false;
    return !!(await this.trips.findOne({ where: { id: tripId, driverId } }));
  }

  async tripBookings(tripId: string): Promise<Booking[]> {
    const records = await this.bookings.find({
      where: { tripId },
      relations: ['passenger', 'trip', 'trip.driver'],
      order: { createdAt: 'DESC' },
    });
    await this.attachInterruptions(records);
    return records;
  }

  async viewerOwnsBooking(id: string, viewerId: string): Promise<boolean> {
    if (!viewerId) return false;
    return this.bookings.exists({
      where: [
        { id, passengerId: viewerId },
        { id, trip: { driverId: viewerId } },
      ],
    });
  }

  async bookingDetail(id: string): Promise<Booking | null> {
    const booking = await this.bookings.findOne({
      where: { id },
      relations: ['trip', 'trip.driver', 'passenger'],
    });
    if (booking) await this.attachInterruptions([booking]);
    return booking;
  }

  private async attachInterruptions(bookings: Booking[]): Promise<void> {
    if (!bookings.length) return;
    const bookingIds = bookings.map((booking) => booking.id).filter(Boolean);
    const tripIds = [
      ...new Set(bookings.map((booking) => booking.tripId).filter(Boolean)),
    ];
    // Two batch reads, never two queries per booking. Preserve the newest request.
    const passengers = bookingIds.length
      ? await this.passengerInterruptions.find({
          where: {
            bookingId: In(bookingIds),
            status: TripInterruptionStatus.PENDING,
          },
          order: { createdAt: 'DESC' },
        })
      : [];
    const passengerByBooking = new Map<
      string,
      PassengerTripInterruptionRequest
    >();
    for (const request of passengers)
      if (!passengerByBooking.has(request.bookingId))
        passengerByBooking.set(request.bookingId, request);
    const drivers = tripIds.length
      ? await this.driverInterruptions.find({
          where: {
            tripId: In(tripIds),
            status: In([
              TripInterruptionStatus.PENDING,
              TripInterruptionStatus.CONFIRMED,
            ]),
          },
          relations: ['confirmations', 'confirmations.passenger'],
          order: { createdAt: 'DESC' },
        })
      : [];
    const driverByTrip = new Map<string, DriverTripInterruptionRequest>();
    for (const request of drivers)
      if (!driverByTrip.has(request.tripId))
        driverByTrip.set(request.tripId, request);
    for (const booking of bookings) {
      const driverRequest = driverByTrip.get(booking.tripId) ?? null;
      booking.interruptionRequest = passengerByBooking.get(booking.id) ?? null;
      booking.tripInterruptionRequest = driverRequest;
      if (booking.trip) booking.trip.interruptionRequest = driverRequest;
    }
  }
}
