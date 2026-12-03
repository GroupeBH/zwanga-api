import { Injectable, NotFoundException } from '@nestjs/common';
import { CacheService } from '../../common/services/cache.service';
import { attachBookingRoutePreviews } from '../../common/route-preview';
import type { HistoryPageQuery } from '../../common/history-page';
import type { Booking } from '../entities/booking.entity';
import { BookingReadRepository } from '../repositories/booking-read.repository';

/** Read use cases own authorization/cache policy; persistence stays behind the port. */
@Injectable()
export class BookingReadsService {
  private readonly cacheTtl = 180;

  constructor(
    private readonly repository: BookingReadRepository,
    private readonly cache: CacheService,
  ) {}

  async findPassengerHistory(passengerId: string, options: HistoryPageQuery) {
    const page = await this.repository.passengerHistory(passengerId, options);
    if (page.data.length)
      await attachBookingRoutePreviews(this.cache, page.data);
    return page;
  }

  async findMineForTrip(
    passengerId: string,
    tripId: string,
  ): Promise<Booking[]> {
    const records = await this.repository.passengerTrip(passengerId, tripId);
    await attachBookingRoutePreviews(this.cache, records);
    return records;
  }

  async findAllByPassenger(
    passengerId: string,
    activityOnly = false,
  ): Promise<Booking[]> {
    const key = CacheService.getBookingsByPassengerKey(passengerId);
    // Never acknowledge a fresh SQL activity revision with an older cached list.
    const cached = activityOnly
      ? undefined
      : await this.cache.get<Booking[]>(key);
    if (cached) return cached;
    const records = await this.repository.passengerBookings(
      passengerId,
      activityOnly,
    );
    await attachBookingRoutePreviews(this.cache, records);
    if (!activityOnly) await this.cache.set(key, records, this.cacheTtl);
    return records;
  }

  async findAllByTrip(tripId: string, driverId: string): Promise<Booking[]> {
    // Current ownership must be checked before accessing the shared cache.
    if (!driverId || !(await this.repository.driverOwnsTrip(tripId, driverId)))
      throw new NotFoundException('Trajet non trouvé');
    const key = CacheService.getBookingsByTripKey(tripId);
    const cached = await this.cache.get<Booking[]>(key);
    if (cached) return cached;
    const records = await this.repository.tripBookings(tripId);
    await this.cache.set(key, records, this.cacheTtl);
    return records;
  }

  async findOneForViewer(id: string, viewerId: string): Promise<Booking> {
    if (!viewerId || !(await this.repository.viewerOwnsBooking(id, viewerId)))
      throw new NotFoundException('Réservation non trouvée');
    return this.findOne(id);
  }

  /** Internal read only; HTTP callers must use findOneForViewer. */
  async findOne(id: string): Promise<Booking> {
    const key = CacheService.getBookingKey(id);
    const cached = await this.cache.get<Booking>(key);
    if (cached) return cached;
    const record = await this.repository.bookingDetail(id);
    if (!record) throw new NotFoundException('Réservation non trouvée');
    await this.cache.set(key, record, this.cacheTtl);
    return record;
  }
}
