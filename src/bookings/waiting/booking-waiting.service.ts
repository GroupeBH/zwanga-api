import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import {
  BookingDestinationChange,
  BookingDestinationChangeStatus as ChangeStatus,
} from '../destination-changes/booking-destination-change.entity';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { CacheService } from '../../common/services/cache.service';
import { isFreshLocationTimestamp } from '../../common/utils/tracking-coordinates';
import { enqueueTransactionalNotification } from '../../notifications/transactional-notification';
import { calculatePointDistanceMeters, hasFreshGpsPair } from '../progression/ride-progress-geometry';
import {
  BookingPassengerSeparation,
  BookingWait,
  BookingWaitFeeStatus as FeeStatus,
  BookingWaitKind as Kind,
  BookingWaitStatus as Status,
} from './booking-wait.entity';
import {
  addWaitFeeToFare,
  calculateWaitFee,
  formatWaitAmount,
  isBoarded,
  isDroppedOff,
  PICKUP_DEPARTURE_METERS,
  pickupWaitEnd,
  pickupWaitStart,
  STOP_REQUEST_TTL_MS,
  STOP_VEHICLE_RESUMED_METERS,
  WAIT_TERMS,
  waitBillingEnd,
  waitFeeBlockReason,
  waitFreeUntil,
} from './waiting.policy';
import type { DeclineBookingStopDto, RequestBookingStopDto } from './waiting.dto';

export type WaitEndReason =
  | 'passenger_returned'
  | 'driver_resumed'
  | 'vehicle_moved'
  | 'max_duration'
  | 'boarding_validated'
  | 'departure_unknown'
  | 'ride_finished';

/** Fare fields changed by a charged waiting fee, to refresh an entity already held in memory. */
export interface WaitFarePatch {
  grossPaymentAmount: number;
  paymentAmount: number;
  waitingFeeAmount: number;
  passengerPaymentRate: number | null;
}

const OPEN_STOP = [Status.REQUESTED, Status.ACTIVE];

/** Waiting ledger: pickup waiting, passenger stops and the fees they add to one booking.
 * Every price change happens under the booking row lock, in the transaction that records its reason.
 */
@Injectable()
export class BookingWaitingService {
  private readonly logger = new Logger(BookingWaitingService.name);
  constructor(
    private readonly dataSource: DataSource,
    private readonly cache: CacheService,
  ) {}

  /** Driver navigation only. No history or side effects, four reads regardless of occupancy. */
  async readDriverActions(tripId: string, driverId: string) {
    const manager = this.dataSource.manager;
    const trip = await manager.findOne(Trip, {
      where: { id: tripId, driverId, status: TripStatus.ACTIVE },
      select: ['id', 'departureDate'],
    });
    if (!trip) throw new NotFoundException('Trajet en cours introuvable.');
    const bookings = (await manager.find(Booking, {
      where: { tripId, status: BookingStatus.ACCEPTED },
      select: ['id', 'tripId', 'status', 'pickedUp', 'pickedUpAt', 'pickedUpConfirmedAt',
        'pickedUpConfirmedByPassenger', 'droppedOff', 'droppedOffAt', 'droppedOffConfirmedAt',
        'droppedOffConfirmedByPassenger', 'driverPickupArrivedAt', 'pickupWaitSettledAt', 'waitingFeeAmount'],
    })).filter(booking => !isDroppedOff(booking));
    if (!bookings.length) return { tripId, actions: [] };
    const bookingId = In(bookings.map(booking => booking.id));
    const [stops, changes] = await Promise.all([
      manager.find(BookingWait, {
        where: { tripId, driverId, bookingId, kind: Kind.STOP, status: In(OPEN_STOP) },
      }),
      manager.find(BookingDestinationChange, {
        where: { tripId, driverId, bookingId, status: ChangeStatus.PENDING_DRIVER },
        select: ['id', 'bookingId', 'tripId', 'status', 'expiresAt', 'proposedDestination',
          'proposedDestinationReference', 'previousDestination', 'previousPassengerAmount',
          'proposedPassengerAmount', 'currency'],
      }),
    ]);
    const now = new Date();
    const openStops = new Map(stops
      .filter(stop => stop.status === Status.ACTIVE || (stop.expiresAt && stop.expiresAt > now))
      .map(stop => [stop.bookingId, stop]));
    const pending = new Map(changes.filter(change => change.expiresAt > now)
      .map(change => [change.bookingId, change]));
    return {
      tripId,
      actions: bookings.map(booking => {
        booking.trip = trip;
        const stop = openStops.get(booking.id);
        return {
          bookingId: booking.id,
          waiting: {
            serverTime: now.toISOString(),
            terms: WAIT_TERMS,
            totalFeeAmount: Number(booking.waitingFeeAmount ?? 0),
            pickup: this.pickupView(booking, null, now),
            stop: stop ? this.view(stop, now) : null,
          },
          destinationChange: isBoarded(booking) ? pending.get(booking.id) ?? null : null,
        };
      }),
    };
  }

  async read(bookingId: string, viewerId: string) {
    const booking = await this.dataSource.manager.findOne(Booking, { where: { id: bookingId }, relations: ['trip'] });
    if (!booking) throw new NotFoundException('Réservation non trouvée.');
    if (booking.passengerId !== viewerId && booking.trip?.driverId !== viewerId) throw new ForbiddenException();
    if (isDroppedOff(booking) && booking.activeStopStartedAt) await this.closeStopsOfFinishedRide(bookingId);
    await this.expireStaleRequests(this.dataSource.manager, bookingId);
    const [pickupWait, stops, separations] = await Promise.all([
      this.dataSource.manager.findOne(BookingWait, { where: { bookingId, kind: Kind.PICKUP } }),
      this.dataSource.manager.find(BookingWait, { where: { bookingId, kind: Kind.STOP }, order: { createdAt: 'DESC', id: 'DESC' }, take: 10 }),
      this.dataSource.manager.find(BookingPassengerSeparation, { where: { bookingId }, order: { startedAt: 'DESC' }, take: 10 }),
    ]);
    const now = new Date();
    const open = stops.find(stop => OPEN_STOP.includes(stop.status));
    const blocked = this.stopBlockReason(booking);
    return {
      serverTime: now.toISOString(),
      terms: WAIT_TERMS,
      // Closing a stop of a finished ride never changes the price: the amount read above is still current.
      totalFeeAmount: Number(booking.waitingFeeAmount ?? 0),
      pickup: this.pickupView(booking, pickupWait, now),
      stop: open ? this.view(open, now) : null,
      stops: stops.map(stop => this.view(stop, now)),
      separations: separations.map(separation => ({
        id: separation.id,
        waitId: separation.waitId,
        startedAt: separation.startedAt,
        lastObservedAt: separation.lastObservedAt,
        endedAt: separation.endedAt,
        maxDistanceMeters: separation.maxDistanceMeters,
      })),
      canRequestStop: !blocked && !open,
      requestBlockedReason: blocked,
    };
  }

  async requestStop(bookingId: string, passengerId: string, dto: RequestBookingStopDto) {
    const saved = await this.dataSource.transaction(async manager => {
      const { booking, trip } = await this.lock(manager, bookingId);
      if (booking.passengerId !== passengerId) throw new NotFoundException('Réservation non trouvée.');
      const blocked = this.stopBlockReason(booking);
      if (blocked) throw new BadRequestException({ code: 'BOOKING_STOP_UNAVAILABLE', message: blocked });
      await this.expireStaleRequests(manager, bookingId);
      if (await manager.findOne(BookingWait, { where: { bookingId, kind: Kind.STOP, status: In(OPEN_STOP) } })) {
        throw new ConflictException({ code: 'BOOKING_STOP_ALREADY_OPEN', message: 'Un arrêt est déjà demandé ou en cours pour ce trajet.' });
      }
      const now = new Date();
      const wait = await manager.save(manager.create(BookingWait, {
        bookingId,
        tripId: booking.tripId,
        passengerId,
        driverId: trip.driverId,
        kind: Kind.STOP,
        status: Status.REQUESTED,
        note: dto.note?.trim() || null,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + STOP_REQUEST_TTL_MS),
        freeMinutes: WAIT_TERMS.freeMinutes,
        ratePerMinute: WAIT_TERMS.ratePerMinute,
        maxBillableMinutes: WAIT_TERMS.maxBillableMinutes,
      }));
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-stop:${wait.id}:requested`,
        userId: trip.driverId,
        title: 'Demande d’arrêt',
        body: `Le passager demande un arrêt${wait.note ? ` : ${wait.note}` : ''}. Démarrez l’arrêt dans le détail du trajet une fois le véhicule immobilisé, ou refusez-le.`,
        data: { type: 'booking_stop_requested', bookingId, tripId: booking.tripId, stopId: wait.id, role: 'driver' },
      });
      return wait;
    });
    await this.invalidate(saved);
    return this.view(saved, new Date());
  }

  async startStop(bookingId: string, stopId: string, driverId: string) {
    const saved = await this.dataSource.transaction(async manager => {
      const { booking, trip } = await this.lock(manager, bookingId);
      if (trip.driverId !== driverId) throw new ForbiddenException('Seul le conducteur de ce trajet peut démarrer l’arrêt.');
      const wait = await this.lockStop(manager, bookingId, stopId, [Status.REQUESTED]);
      const now = new Date();
      if (wait.expiresAt && wait.expiresAt.getTime() <= now.getTime()) {
        wait.status = Status.EXPIRED;
        wait.respondedAt = now;
        return manager.save(wait);
      }
      const blocked = this.stopBlockReason(booking);
      if (blocked) throw new BadRequestException({ code: 'BOOKING_STOP_UNAVAILABLE', message: blocked });
      wait.status = Status.ACTIVE;
      wait.respondedAt = now;
      wait.startedAt = now;
      wait.startLocation = isFreshLocationTimestamp(trip.lastLocationUpdateAt, now) ? trip.currentLocation : null;
      const started = await manager.save(wait);
      await manager.query('UPDATE bookings SET "activeStopStartedAt" = $2 WHERE id = $1', [bookingId, now]);
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-stop:${wait.id}:started`,
        userId: booking.passengerId,
        title: 'Arrêt démarré',
        body: `Le conducteur vous attend. Les ${wait.freeMinutes} premières minutes sont gratuites, puis chaque minute coûte ${formatWaitAmount(wait.ratePerMinute)} FC. Indiquez votre retour dans le suivi du trajet.`,
        data: { type: 'booking_stop_started', bookingId, tripId: booking.tripId, stopId: wait.id, role: 'passenger' },
      });
      return started;
    });
    await this.invalidate(saved);
    return this.view(saved, new Date());
  }

  async declineStop(bookingId: string, stopId: string, driverId: string, dto: DeclineBookingStopDto) {
    const saved = await this.dataSource.transaction(async manager => {
      const { booking, trip } = await this.lock(manager, bookingId);
      if (trip.driverId !== driverId) throw new ForbiddenException('Seul le conducteur de ce trajet peut répondre.');
      const wait = await this.lockStop(manager, bookingId, stopId, [Status.REQUESTED]);
      wait.status = Status.DECLINED;
      wait.respondedAt = new Date();
      wait.declineReason = dto.reason?.trim() || null;
      const declined = await manager.save(wait);
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-stop:${wait.id}:declined`,
        userId: booking.passengerId,
        title: 'Arrêt refusé',
        body: wait.declineReason ? `Le conducteur ne peut pas s’arrêter : ${wait.declineReason}` : 'Le conducteur ne peut pas s’arrêter maintenant. Le trajet continue sans frais.',
        data: { type: 'booking_stop_declined', bookingId, tripId: booking.tripId, stopId: wait.id, role: 'passenger' },
      });
      return declined;
    });
    await this.invalidate(saved);
    return this.view(saved, new Date());
  }

  async cancelStop(bookingId: string, stopId: string, passengerId: string) {
    const saved = await this.dataSource.transaction(async manager => {
      const { booking } = await this.lock(manager, bookingId);
      if (booking.passengerId !== passengerId) throw new NotFoundException('Réservation non trouvée.');
      const wait = await this.lockStop(manager, bookingId, stopId, [Status.REQUESTED]);
      wait.status = Status.CANCELLED;
      wait.respondedAt = new Date();
      const cancelled = await manager.save(wait);
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-stop:${wait.id}:cancelled`,
        userId: wait.driverId,
        title: 'Demande d’arrêt annulée',
        body: 'Le passager a retiré sa demande d’arrêt. Le trajet continue normalement.',
        data: { type: 'booking_stop_cancelled', bookingId, tripId: booking.tripId, stopId: wait.id, role: 'driver' },
      });
      return cancelled;
    });
    await this.invalidate(saved);
    return this.view(saved, new Date());
  }

  /** Either participant ends the stop; the passenger must be back at the vehicle when GPS can tell. */
  async endStop(bookingId: string, stopId: string, userId: string) {
    const outcome = await this.dataSource.transaction(async manager => {
      const { booking, trip } = await this.lock(manager, bookingId);
      const passenger = booking.passengerId === userId;
      if (!passenger && trip.driverId !== userId) throw new ForbiddenException();
      const wait = await this.lockStop(manager, bookingId, stopId, [Status.ACTIVE]);
      const now = new Date();
      if (passenger && hasFreshGpsPair(booking, now)) {
        const distance = calculatePointDistanceMeters(trip.currentLocation, booking.passengerCurrentLocation);
        if (distance !== null && distance > STOP_VEHICLE_RESUMED_METERS) {
          throw new ConflictException({
            code: 'BOOKING_STOP_PASSENGER_AWAY',
            message: `Vous êtes encore à environ ${Math.round(distance)} m du véhicule. Rejoignez-le avant d’indiquer votre retour.`,
          });
        }
      }
      return this.close(manager, booking, wait, now, passenger ? 'passenger_returned' : 'driver_resumed', userId);
    });
    await this.invalidate(outcome.wait);
    return this.view(outcome.wait, new Date());
  }

  /** Automatic end from GPS progress (vehicle left, ceiling reached). Never throws for a stop already closed. */
  async endActiveStopBySystem(bookingId: string, endedAt: Date, reason: WaitEndReason): Promise<WaitFarePatch | null> {
    const outcome = await this.dataSource.transaction(async manager => {
      const { booking } = await this.lock(manager, bookingId);
      const wait = await manager.findOne(BookingWait, {
        where: { bookingId, kind: Kind.STOP, status: Status.ACTIVE },
        lock: { mode: 'pessimistic_write' },
      });
      if (!wait) {
        await manager.query('UPDATE bookings SET "activeStopStartedAt" = NULL WHERE id = $1', [bookingId]);
        return null;
      }
      return this.close(manager, booking, wait, endedAt, reason, null);
    });
    if (!outcome) return null;
    await this.invalidate(outcome.wait);
    return outcome.fare;
  }

  /** Bills the driver's wait at the pickup point once boarding is validated. Idempotent per booking.
   * `togetherSince` is the earliest evidence that the passenger had joined the vehicle, when known.
   */
  async settlePickupWait(bookingId: string, togetherSince?: Date | null): Promise<WaitFarePatch | null> {
    const outcome = await this.dataSource.transaction(async manager => {
      const { booking, trip } = await this.lock(manager, bookingId);
      if (booking.pickupWaitSettledAt || !booking.pickedUp) return null;
      const now = new Date();
      await manager.query('UPDATE bookings SET "pickupWaitSettledAt" = $2 WHERE id = $1', [bookingId, now]);
      if (!booking.driverPickupArrivedAt || !trip.driverId) return null;
      const startedAt = pickupWaitStart(new Date(booking.driverPickupArrivedAt), trip.departureDate);
      const awayMeters = calculatePointDistanceMeters(trip.currentLocation, booking.passengerOriginPoint ?? trip.departurePoint);
      const { endedAt, departureUnknown } = pickupWaitEnd({
        startedAt,
        validatedAt: new Date(booking.pickedUpAt ?? now),
        togetherSince,
        lastSeenAtPickup: booking.pickupWaitEndedAt,
        vehicleAway: awayMeters !== null && awayMeters > PICKUP_DEPARTURE_METERS,
      });
      const wait = manager.create(BookingWait, {
        bookingId,
        tripId: booking.tripId,
        passengerId: booking.passengerId,
        driverId: trip.driverId,
        kind: Kind.PICKUP,
        status: Status.ACTIVE,
        requestedAt: startedAt,
        startedAt,
        freeMinutes: WAIT_TERMS.freeMinutes,
        ratePerMinute: WAIT_TERMS.ratePerMinute,
        maxBillableMinutes: WAIT_TERMS.maxBillableMinutes,
      });
      return this.close(manager, booking, wait, endedAt, departureUnknown ? 'departure_unknown' : 'boarding_validated', null);
    });
    if (!outcome) return null;
    if (outcome.fare) await this.invalidate(outcome.wait);
    return outcome.fare;
  }

  /** Tells the passenger the waiting rule when the driver reaches the pickup point. Once per booking. */
  async notifyDriverWaiting(booking: Booking): Promise<void> {
    if (!this.hasPrice(booking) || !booking.driverPickupArrivedAt) return;
    const early = pickupWaitStart(new Date(booking.driverPickupArrivedAt), booking.trip?.departureDate).getTime() >
      new Date(booking.driverPickupArrivedAt).getTime();
    await enqueueTransactionalNotification(this.dataSource.manager, {
      eventKey: `booking-pickup-wait:${booking.id}:driver-arrived`,
      userId: booking.passengerId,
      title: 'Votre conducteur est arrivé',
      body: `Il vous attend au point d’embarquement. L’attente est gratuite ${early ? `jusqu’à ${WAIT_TERMS.freeMinutes} minutes après l’heure de départ prévue` : `pendant ${WAIT_TERMS.freeMinutes} minutes`}, puis chaque minute avant votre embarquement ajoute ${formatWaitAmount(WAIT_TERMS.ratePerMinute)} FC au prix du trajet.`,
      data: {
        type: 'booking_pickup_wait_started',
        bookingId: booking.id,
        tripId: booking.tripId,
        role: 'passenger',
        freeMinutes: WAIT_TERMS.freeMinutes,
        ratePerMinute: WAIT_TERMS.ratePerMinute,
      },
    });
  }

  /** Tells the passenger once that the free waiting at the pickup point is over. */
  async notifyPaidPickupWait(booking: Booking): Promise<void> {
    if (!this.hasPrice(booking)) return;
    await this.dataSource.transaction(async manager => {
      const claimed = await manager.query(
        `UPDATE bookings SET "pickupWaitNoticeAt" = now()
          WHERE id = $1 AND "pickupWaitNoticeAt" IS NULL AND "pickupWaitSettledAt" IS NULL
            AND status = 'accepted' AND "pickedUp" = false RETURNING id`,
        [booking.id],
      );
      if (!this.returnedRows(claimed).length) return;
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-pickup-wait:${booking.id}:paid-started`,
        userId: booking.passengerId,
        title: 'Votre conducteur vous attend',
        body: `Les ${WAIT_TERMS.freeMinutes} minutes d’attente gratuites sont écoulées. Chaque minute supplémentaire avant votre embarquement ajoute ${formatWaitAmount(WAIT_TERMS.ratePerMinute)} FC au prix du trajet.`,
        data: { type: 'booking_pickup_wait_paid_started', bookingId: booking.id, tripId: booking.tripId, role: 'passenger' },
      });
    });
  }

  /** Tells the passenger once that the free part of an active stop is over. */
  async notifyPaidStop(bookingId: string, stopId: string): Promise<void> {
    await this.dataSource.transaction(async manager => {
      const claimed = await manager.query(
        `UPDATE booking_waits SET "paidNoticeAt" = now(), "updatedAt" = now()
          WHERE id = $1 AND "bookingId" = $2 AND status = 'active' AND "paidNoticeAt" IS NULL
          RETURNING "passengerId", "tripId", "freeMinutes", "ratePerMinute"`,
        [stopId, bookingId],
      );
      const row = this.returnedRows(claimed)[0];
      if (!row) return;
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-stop:${stopId}:paid-started`,
        userId: String(row.passengerId),
        title: 'Arrêt : attente payante',
        body: `Les ${Number(row.freeMinutes)} minutes gratuites de l’arrêt sont écoulées. Chaque minute supplémentaire ajoute ${formatWaitAmount(Number(row.ratePerMinute))} FC au prix du trajet jusqu’à votre retour.`,
        data: { type: 'booking_stop_paid_started', bookingId, tripId: String(row.tripId), stopId, role: 'passenger' },
      });
    });
  }

  /** A ride that ended with a stop still open: close the stop at the drop-off time, without touching the settled price. */
  private async closeStopsOfFinishedRide(bookingId: string): Promise<void> {
    const closed = await this.dataSource.transaction(async manager => {
      const { booking } = await this.lock(manager, bookingId);
      if (!isDroppedOff(booking)) return null;
      const wait = await manager.findOne(BookingWait, {
        where: { bookingId, kind: Kind.STOP, status: Status.ACTIVE },
        lock: { mode: 'pessimistic_write' },
      });
      if (!wait) {
        await manager.query('UPDATE bookings SET "activeStopStartedAt" = NULL WHERE id = $1', [bookingId]);
        return null;
      }
      const droppedOffAt = new Date(booking.droppedOffAt ?? booking.droppedOffConfirmedAt ?? new Date());
      return this.close(manager, booking, wait, droppedOffAt, 'ride_finished', null);
    });
    if (closed) await this.invalidate(closed.wait);
  }

  /** Ends a waiting period, computes its fee and adds it to the booking price when the price can still change. */
  private async close(
    manager: EntityManager,
    booking: Booking,
    wait: BookingWait,
    endedAt: Date,
    reason: WaitEndReason,
    endedByUserId: string | null,
  ): Promise<{ wait: BookingWait; fare: WaitFarePatch | null }> {
    const startedAt = wait.startedAt!;
    const end = new Date(Math.max(startedAt.getTime(), endedAt.getTime()));
    const fee = calculateWaitFee(startedAt, end, wait);
    wait.status = Status.ENDED;
    wait.endedAt = end;
    wait.endReason = reason;
    wait.endedByUserId = endedByUserId;
    wait.billableMinutes = fee.billableMinutes;
    wait.feeAmount = fee.feeAmount;
    let fare: WaitFarePatch | null = null;
    if (fee.feeAmount > 0) {
      const blocked = waitFeeBlockReason(booking, fee.feeAmount);
      if (blocked) {
        wait.feeStatus = FeeStatus.NOT_CHARGED;
        wait.feeNotChargedReason = blocked;
      } else {
        const next = addWaitFeeToFare(booking, fee.feeAmount);
        // Explicit SQL: the fee marker is not writable by entity saves, and the three amounts move together.
        await manager.query(
          `UPDATE bookings SET "grossPaymentAmount" = $2, "paymentAmount" = $3, "waitingFeeAmount" = $4,
              "passengerPaymentRate" = $5, "updatedAt" = now() WHERE id = $1`,
          [booking.id, next.grossAmount, next.passengerAmount, next.waitingFeeAmount, next.passengerPaymentRate],
        );
        wait.feeStatus = FeeStatus.CHARGED;
        fare = {
          grossPaymentAmount: next.grossAmount,
          paymentAmount: next.passengerAmount,
          waitingFeeAmount: next.waitingFeeAmount,
          passengerPaymentRate: next.passengerPaymentRate,
        };
      }
    }
    const saved = await manager.save(wait);
    if (wait.kind === Kind.STOP) {
      await manager.query('UPDATE bookings SET "activeStopStartedAt" = NULL WHERE id = $1', [booking.id]);
    }
    await this.notifyClosed(manager, booking, saved, fare);
    return { wait: saved, fare };
  }

  private async notifyClosed(manager: EntityManager, booking: Booking, wait: BookingWait, fare: WaitFarePatch | null) {
    const minutes = Math.floor((wait.endedAt!.getTime() - wait.startedAt!.getTime()) / 60_000);
    const pickup = wait.kind === Kind.PICKUP;
    // A free wait at the pickup point needs no message; a stop always tells both people it is over.
    if (pickup && wait.feeAmount <= 0) return;
    const place = pickup ? 'au point d’embarquement' : 'pendant l’arrêt';
    const charged = wait.feeStatus === FeeStatus.CHARGED;
    const passengerBody = wait.feeAmount <= 0
      ? `Arrêt terminé après ${minutes} min, sans frais. Le trajet reprend.`
      : charged
        ? `Attente ${place} : ${minutes} min, dont ${wait.billableMinutes} min facturées. ${formatWaitAmount(wait.feeAmount)} FC ont été ajoutés au prix du trajet, qui passe à ${formatWaitAmount(fare!.paymentAmount)} FC.`
        : `Attente ${place} : ${minutes} min. Les frais d’attente de ${formatWaitAmount(wait.feeAmount)} FC n’ont pas été ajoutés car le règlement du trajet avait déjà commencé.`;
    const driverBody = wait.feeAmount <= 0
      ? `Arrêt terminé après ${minutes} min, sans frais d’attente.`
      : charged
        ? `Attente ${place} : ${wait.billableMinutes} min facturées. ${formatWaitAmount(wait.feeAmount)} FC ont été ajoutés au prix à percevoir auprès du passager.`
        : `Attente ${place} : les frais de ${formatWaitAmount(wait.feeAmount)} FC n’ont pas pu être ajoutés car le règlement du trajet avait déjà commencé.`;
    const title = pickup ? 'Frais d’attente à l’embarquement' : 'Arrêt terminé';
    const data = {
      type: pickup ? 'booking_pickup_wait_charged' : 'booking_stop_ended',
      bookingId: booking.id,
      tripId: booking.tripId,
      stopId: wait.id,
      feeAmount: wait.feeAmount,
      feeStatus: wait.feeStatus,
      currency: wait.currency ?? 'CDF',
    };
    await enqueueTransactionalNotification(manager, {
      eventKey: `booking-wait:${wait.id}:ended:passenger`,
      userId: booking.passengerId,
      title,
      body: passengerBody,
      data: { ...data, role: 'passenger' },
    });
    await enqueueTransactionalNotification(manager, {
      eventKey: `booking-wait:${wait.id}:ended:driver`,
      userId: wait.driverId,
      title,
      body: driverBody,
      data: { ...data, role: 'driver' },
    });
  }

  /** Trip first, then booking: same lock order as ride declarations and destination changes. */
  private async lock(manager: EntityManager, bookingId: string) {
    const tripId = (await manager.findOne(Booking, { where: { id: bookingId }, select: { id: true, tripId: true } }))?.tripId;
    const trip = tripId ? await manager.findOne(Trip, { where: { id: tripId }, lock: { mode: 'pessimistic_write' } }) : null;
    const booking = await manager.findOne(Booking, { where: { id: bookingId }, lock: { mode: 'pessimistic_write' } });
    if (!booking || !trip) throw new NotFoundException('Réservation non trouvée.');
    booking.trip = trip;
    return { booking, trip };
  }

  private async lockStop(manager: EntityManager, bookingId: string, stopId: string, expected: Status[]) {
    const wait = await manager.findOne(BookingWait, {
      where: { id: stopId, bookingId, kind: Kind.STOP },
      lock: { mode: 'pessimistic_write' },
    });
    if (!wait) throw new NotFoundException('Arrêt introuvable.');
    if (!expected.includes(wait.status)) {
      throw new ConflictException({ code: 'BOOKING_STOP_STATE_CHANGED', message: 'Cet arrêt a déjà été traité. Actualisez le trajet.', status: wait.status });
    }
    return wait;
  }

  private async expireStaleRequests(manager: EntityManager, bookingId: string) {
    await manager.createQueryBuilder().update(BookingWait)
      .set({ status: Status.EXPIRED, respondedAt: () => 'CURRENT_TIMESTAMP' })
      .where('"bookingId" = :bookingId AND kind = :kind AND status = :status AND "expiresAt" <= CURRENT_TIMESTAMP',
        { bookingId, kind: Kind.STOP, status: Status.REQUESTED })
      .execute();
  }

  /** Message explaining why no stop can be requested or started now, or null. */
  private stopBlockReason(booking: Booking): string | null {
    if (booking.isGuestRide) return 'Le suivi à distance ne permet pas de demander un arrêt.';
    const trip = booking.trip;
    if (!trip || trip.status !== TripStatus.ACTIVE || booking.status !== BookingStatus.ACCEPTED || !isBoarded(booking) || isDroppedOff(booking)) {
      return 'Un arrêt ne peut être demandé que pendant un trajet en cours, une fois le passager à bord.';
    }
    if (!trip.driverId) return 'Le conducteur du trajet est introuvable.';
    const blocked = waitFeeBlockReason({ ...booking, pickedUp: true } as Booking, 0);
    if (blocked === 'payment_started') return 'Un arrêt ne peut plus être demandé après le démarrage du règlement du trajet.';
    return null;
  }

  private pickupView(booking: Booking, wait: BookingWait | null, now: Date) {
    if (wait) return { ...this.view(wait, now), status: 'settled' as const };
    if (!booking.driverPickupArrivedAt || booking.pickupWaitSettledAt || isBoarded(booking) || booking.status !== BookingStatus.ACCEPTED) return null;
    const startedAt = pickupWaitStart(new Date(booking.driverPickupArrivedAt), booking.trip?.departureDate);
    return {
      status: 'waiting' as const,
      driverArrivedAt: booking.driverPickupArrivedAt,
      startedAt,
      freeUntil: waitFreeUntil(startedAt),
      billingEndsAt: waitBillingEnd(startedAt),
      estimate: calculateWaitFee(startedAt, now),
    };
  }

  private view(wait: BookingWait, now: Date) {
    const active = wait.status === Status.ACTIVE && wait.startedAt;
    return {
      id: wait.id,
      kind: wait.kind,
      status: wait.status,
      note: wait.note,
      requestedAt: wait.requestedAt,
      expiresAt: wait.expiresAt,
      respondedAt: wait.respondedAt,
      declineReason: wait.declineReason,
      startedAt: wait.startedAt,
      endedAt: wait.endedAt,
      endReason: wait.endReason,
      freeMinutes: wait.freeMinutes,
      ratePerMinute: Number(wait.ratePerMinute),
      maxBillableMinutes: wait.maxBillableMinutes,
      billableMinutes: wait.billableMinutes,
      feeAmount: Number(wait.feeAmount ?? 0),
      feeStatus: wait.feeStatus,
      feeNotChargedReason: wait.feeNotChargedReason,
      currency: wait.currency ?? 'CDF',
      freeUntil: wait.startedAt ? waitFreeUntil(wait.startedAt, wait) : null,
      billingEndsAt: wait.startedAt ? waitBillingEnd(wait.startedAt, wait) : null,
      estimate: active ? calculateWaitFee(wait.startedAt!, now, wait) : null,
    };
  }

  /** A free ride never carries a waiting fee, so it gets no fee notice either. */
  private hasPrice(booking: Booking): boolean {
    return Number(booking.paymentAmount ?? 0) > 0;
  }

  /** TypeORM returns [rows, count] for UPDATE ... RETURNING on PostgreSQL; accept plain rows too. */
  private returnedRows(result: unknown): Record<string, unknown>[] {
    if (!Array.isArray(result)) return [];
    return Array.isArray(result[0]) ? (result[0] as Record<string, unknown>[]) : (result as Record<string, unknown>[]).filter(row => row && typeof row === 'object');
  }

  private async invalidate(wait: Pick<BookingWait, 'bookingId' | 'tripId' | 'passengerId'>) {
    try {
      await Promise.all([
        this.cache.del(CacheService.getBookingKey(wait.bookingId)),
        this.cache.del(CacheService.getBookingsByPassengerKey(wait.passengerId)),
        this.cache.del(CacheService.getBookingsByTripKey(wait.tripId)),
        this.cache.del(CacheService.getTripKey(wait.tripId)),
      ]);
    } catch (error) {
      this.logger.warn(`Cache invalidation failed after a waiting change: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
