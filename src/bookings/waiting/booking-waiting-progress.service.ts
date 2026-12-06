import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { LocationHistoryService } from '../../common/services/location-history.service';
import { isFreshLocationTimestamp } from '../../common/utils/tracking-coordinates';
import { calculatePointDistanceMeters, hasFreshGpsPair, type RideProgressPoint } from '../progression/ride-progress-geometry';
import { BookingWaitingService } from './booking-waiting.service';
import {
  isBoarded,
  isDroppedOff,
  PICKUP_DEPARTURE_METERS,
  pickupWaitStart,
  SEPARATION_END_METERS,
  SEPARATION_START_METERS,
  STOP_VEHICLE_RESUMED_METERS,
  waitBillingEnd,
  waitFreeUntil,
  WAIT_TERMS,
} from './waiting.policy';

type ActiveStop = {
  id: string;
  startedAt: Date;
  startLocation: RideProgressPoint | null;
  paidNoticeAt: Date | null;
  freeMinutes: number;
  ratePerMinute: number;
  maxBillableMinutes: number;
};
type SeparationMemo = { max: number; writtenAt: number };
const SEPARATION_WRITE_INTERVAL_MS = 30_000;
const SEPARATION_WRITE_DISTANCE_METERS = 15;
const MEMO_LIMIT = 5_000;
const point = (value: RideProgressPoint) => JSON.stringify({ type: 'Point', coordinates: value.coordinates });
const GEOGRAPHY = (index: number) => `ST_SetSRID(ST_GeomFromGeoJSON($${index}), 4326)::geography`;

/** Runs on every automatic ride-progress evaluation (GPS tick). In the usual state — no wait to
 * bill, no stop, passenger next to the vehicle — it decides from the booking already read and
 * issues no SQL at all. A failure here never interrupts boarding, drop-off or completion.
 */
@Injectable()
export class BookingWaitingProgressService {
  private readonly logger = new Logger(BookingWaitingProgressService.name);
  private readonly stops = new Map<string, ActiveStop>();
  private readonly separations = new Map<string, SeparationMemo>();
  private warnedUntil = 0;
  constructor(
    private readonly dataSource: DataSource,
    private readonly waiting: BookingWaitingService,
    private readonly locationHistory: LocationHistoryService,
  ) {}

  async onRideProgress(booking: Booking, now = new Date()): Promise<void> {
    if (booking.status !== BookingStatus.ACCEPTED || booking.trip?.status !== TripStatus.ACTIVE) return;
    try {
      if (!isBoarded(booking)) {
        await this.watchPickupWait(booking, now);
        return;
      }
      if (booking.pickedUp && !booking.pickupWaitSettledAt && booking.driverPickupArrivedAt) {
        Object.assign(booking, { pickupWaitSettledAt: now }, await this.waiting.settlePickupWait(booking.id));
      }
      if (isDroppedOff(booking)) return;
      if (booking.activeStopStartedAt) await this.watchActiveStop(booking, now);
      else this.stops.delete(booking.id);
      await this.trackSeparation(booking, now);
    } catch (error) {
      if (now.getTime() < this.warnedUntil) return;
      this.warnedUntil = now.getTime() + 60_000;
      this.logger.warn(`Waiting progress skipped for booking ${booking.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** While the driver waits at the pickup point: one notice when waiting becomes paid, and the
   * end of the wait as soon as the vehicle is seen away from that point.
   */
  private async watchPickupWait(booking: Booking, now: Date) {
    if (!booking.driverPickupArrivedAt || booking.pickupWaitSettledAt || booking.pickupWaitEndedAt) return;
    const pickup = (booking.passengerOriginPoint ?? booking.trip.departurePoint ?? null) as RideProgressPoint | null;
    const away = booking.trip.currentLocation && isFreshLocationTimestamp(booking.trip.lastLocationUpdateAt, now)
      ? calculatePointDistanceMeters(booking.trip.currentLocation, pickup)
      : null;
    if (away !== null && away > PICKUP_DEPARTURE_METERS) {
      const endedAt = await this.lastSeenAtPickup(booking, pickup);
      booking.pickupWaitEndedAt = endedAt;
      await this.dataSource.query('UPDATE bookings SET "pickupWaitEndedAt" = $2 WHERE id = $1 AND "pickupWaitEndedAt" IS NULL', [booking.id, endedAt]);
      return;
    }
    if (booking.pickupWaitNoticeAt) return;
    const startedAt = pickupWaitStart(new Date(booking.driverPickupArrivedAt), booking.trip?.departureDate);
    if (now.getTime() < waitFreeUntil(startedAt).getTime()) return;
    booking.pickupWaitNoticeAt = now;
    await this.waiting.notifyPaidPickupWait(booking);
  }

  /** Latest recorded GPS sample of the vehicle still at the pickup point; the arrival itself when none is left. */
  private async lastSeenAtPickup(booking: Booking, pickup: RideProgressPoint | null): Promise<Date> {
    const arrivedAt = new Date(booking.driverPickupArrivedAt!);
    const history = await this.locationHistory.getDriverLocationHistory(booking.tripId).catch(() => null);
    const samples = history?.samples?.length ? history.samples : [history?.previous, history?.current];
    let last = arrivedAt.getTime();
    for (const sample of samples) {
      if (!sample) continue;
      const recordedAt = new Date(sample.recordedAt).getTime();
      const meters = calculatePointDistanceMeters({ type: 'Point', coordinates: [sample.longitude, sample.latitude] }, pickup);
      if (Number.isFinite(recordedAt) && recordedAt > last && meters !== null && meters <= PICKUP_DEPARTURE_METERS) last = recordedAt;
    }
    return new Date(last);
  }

  private async watchActiveStop(booking: Booking, now: Date) {
    const stop = await this.activeStop(booking);
    if (!stop) {
      // The marker outlived its stop: clear it so later ticks stay free of SQL.
      await this.waiting.endActiveStopBySystem(booking.id, now, 'vehicle_moved');
      booking.activeStopStartedAt = null;
      return;
    }
    const billingEnd = waitBillingEnd(stop.startedAt, stop);
    const driverFresh = Boolean(booking.trip?.currentLocation) && isFreshLocationTimestamp(booking.trip?.lastLocationUpdateAt, now);
    const moved = driverFresh && stop.startLocation
      ? calculatePointDistanceMeters(booking.trip.currentLocation, stop.startLocation)
      : null;
    if (now.getTime() >= billingEnd.getTime() || (moved !== null && moved > STOP_VEHICLE_RESUMED_METERS)) {
      const ceiling = now.getTime() >= billingEnd.getTime();
      const fare = await this.waiting.endActiveStopBySystem(booking.id, ceiling ? billingEnd : now, ceiling ? 'max_duration' : 'vehicle_moved');
      Object.assign(booking, { activeStopStartedAt: null }, fare);
      this.stops.delete(booking.id);
      return;
    }
    if (!stop.startLocation && driverFresh) {
      stop.startLocation = booking.trip.currentLocation as RideProgressPoint;
      await this.dataSource.query(
        `UPDATE booking_waits SET "startLocation" = ${GEOGRAPHY(2)}, "updatedAt" = now() WHERE id = $1 AND status = 'active' AND "startLocation" IS NULL`,
        [stop.id, point(stop.startLocation)],
      );
    }
    if (!stop.paidNoticeAt && now.getTime() >= waitFreeUntil(stop.startedAt, stop).getTime()) {
      stop.paidNoticeAt = now;
      await this.waiting.notifyPaidStop(booking.id, stop.id);
    }
  }

  private async activeStop(booking: Booking): Promise<ActiveStop | null> {
    const known = this.stops.get(booking.id);
    if (known && known.startedAt.getTime() === new Date(booking.activeStopStartedAt!).getTime()) return known;
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT id, "startedAt", ST_AsGeoJSON("startLocation")::json AS "startLocation", "paidNoticeAt",
          "freeMinutes", "ratePerMinute", "maxBillableMinutes"
        FROM booking_waits WHERE "bookingId" = $1 AND kind = 'stop' AND status = 'active' LIMIT 1`,
      [booking.id],
    );
    const row = rows[0];
    if (!row) { this.stops.delete(booking.id); return null; }
    const stop: ActiveStop = {
      id: String(row.id),
      startedAt: new Date(row.startedAt as string),
      startLocation: (row.startLocation as RideProgressPoint | null) ?? null,
      paidNoticeAt: row.paidNoticeAt ? new Date(row.paidNoticeAt as string) : null,
      freeMinutes: Number(row.freeMinutes ?? WAIT_TERMS.freeMinutes),
      ratePerMinute: Number(row.ratePerMinute ?? WAIT_TERMS.ratePerMinute),
      maxBillableMinutes: Number(row.maxBillableMinutes ?? WAIT_TERMS.maxBillableMinutes),
    };
    this.remember(this.stops, booking.id, stop);
    return stop;
  }

  /** Trace of the periods during which an onboard passenger is away from the vehicle. */
  private async trackSeparation(booking: Booking, now: Date) {
    if (!hasFreshGpsPair(booking, now)) return;
    const vehicle = booking.trip.currentLocation as RideProgressPoint;
    const passenger = booking.passengerCurrentLocation as RideProgressPoint;
    const distance = calculatePointDistanceMeters(vehicle, passenger);
    if (distance === null) return;
    const meters = Math.round(distance);
    if (!booking.passengerSeparatedSince) {
      this.separations.delete(booking.id);
      if (meters < SEPARATION_START_METERS) return;
      await this.dataSource.transaction(async manager => {
        await manager.query(
          `INSERT INTO booking_passenger_separations
              ("bookingId", "tripId", "passengerId", "waitId", "startedAt", "lastObservedAt", "startDistanceMeters",
               "maxDistanceMeters", "vehicleStartLocation", "passengerStartLocation", "passengerFarthestLocation")
            VALUES ($1, $2, $3,
              (SELECT id FROM booking_waits WHERE "bookingId" = $1 AND kind = 'stop' AND status = 'active' LIMIT 1),
              $4, $4, $5, $5, ${GEOGRAPHY(6)}, ${GEOGRAPHY(7)}, ${GEOGRAPHY(7)})
            ON CONFLICT ("bookingId") WHERE "endedAt" IS NULL DO NOTHING`,
          [booking.id, booking.tripId, booking.passengerId, now, meters, point(vehicle), point(passenger)],
        );
        await manager.query('UPDATE bookings SET "passengerSeparatedSince" = $2 WHERE id = $1 AND "passengerSeparatedSince" IS NULL', [booking.id, now]);
      });
      booking.passengerSeparatedSince = now;
      this.remember(this.separations, booking.id, { max: meters, writtenAt: now.getTime() });
      return;
    }
    if (meters < SEPARATION_END_METERS) {
      await this.dataSource.transaction(async manager => {
        await manager.query(
          `UPDATE booking_passenger_separations SET "endedAt" = $2, "lastObservedAt" = $2, "endReason" = 'rejoined'
            WHERE "bookingId" = $1 AND "endedAt" IS NULL`,
          [booking.id, now],
        );
        await manager.query('UPDATE bookings SET "passengerSeparatedSince" = NULL WHERE id = $1', [booking.id]);
      });
      booking.passengerSeparatedSince = null;
      this.separations.delete(booking.id);
      return;
    }
    const memo = this.separations.get(booking.id);
    if (memo && meters <= memo.max + SEPARATION_WRITE_DISTANCE_METERS && now.getTime() - memo.writtenAt < SEPARATION_WRITE_INTERVAL_MS) return;
    await this.dataSource.query(
      `UPDATE booking_passenger_separations SET "lastObservedAt" = $2,
          "passengerFarthestLocation" = CASE WHEN $3 > "maxDistanceMeters" THEN ${GEOGRAPHY(4)} ELSE "passengerFarthestLocation" END,
          "maxDistanceMeters" = GREATEST("maxDistanceMeters", $3),
          "waitId" = COALESCE("waitId", (SELECT id FROM booking_waits WHERE "bookingId" = $1 AND kind = 'stop' AND status = 'active' LIMIT 1))
        WHERE "bookingId" = $1 AND "endedAt" IS NULL`,
      [booking.id, now, meters, point(passenger)],
    );
    this.remember(this.separations, booking.id, { max: Math.max(memo?.max ?? 0, meters), writtenAt: now.getTime() });
  }

  /** Process-local optimisation only; the database stays the source of truth. */
  private remember<T>(memo: Map<string, T>, key: string, value: T) {
    if (memo.size >= MEMO_LIMIT && !memo.has(key)) memo.clear();
    memo.set(key, value);
  }
}
