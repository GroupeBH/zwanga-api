import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not, Repository, type Point } from 'typeorm';
import { Booking, BookingPaymentStatus, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { GoogleMapsService } from '../../google-maps/google-maps.service';
import { TravelMode } from '../../google-maps/dto/google-maps.dto';
import { buildPointFromCoordinate, normalizeCoordinateForTrip, pointToCoordinate, LIVE_LOCATION_FRESHNESS_MS, isFreshLocationTimestamp } from '../../common/utils/tracking-coordinates';
import { calculatePointDistanceMeters } from '../progression/ride-progress-geometry';
import { BookingsService } from '../bookings.service';
import { lockTripBookingCreation } from '../bookable-trip-transaction';
import { enqueueTransactionalNotification } from '../../notifications/transactional-notification';
import { BookingDestinationChange, BookingDestinationChangeStatus as ChangeStatus } from './booking-destination-change.entity';
import { DecideBookingDestinationChangeDto, PreviewBookingDestinationChangeDto, RequestBookingDestinationChangeDto } from './destination-change.dto';
import { calculateDestinationChangeFare, DESTINATION_CHANGE_MAX_LOCATION_DRIFT_METERS, DESTINATION_CHANGE_QUOTE_TTL_MS, formatDestinationChangeAmount } from './destination-change.policy';

const MAX_ACTIVE_ROUTE_CHANGE_AGE_MS = 3 * 60 * 1000;

@Injectable()
export class BookingDestinationChangesService {
  constructor(
    @InjectRepository(Booking) private readonly bookingsRepository: Repository<Booking>,
    @InjectRepository(BookingDestinationChange) private readonly changesRepository: Repository<BookingDestinationChange>,
    private readonly dataSource: DataSource,
    private readonly googleMaps: GoogleMapsService,
    private readonly bookingsService: BookingsService,
  ) {}

  async preview(bookingId: string, passengerId: string, dto: PreviewBookingDestinationChangeDto) {
    const booking = await this.loadForPassenger(bookingId, passengerId);
    this.assertChangeable(booking);
    await this.expireStalePending(this.changesRepository.manager, bookingId);
    const pending = await this.changesRepository.findOne({ where: { bookingId, status: ChangeStatus.PENDING_DRIVER } });
    if (pending) throw new ConflictException('Une demande de changement de destination attend déjà la réponse du conducteur.');
    return this.buildQuote(booking, dto);
  }

  async request(bookingId: string, passengerId: string, dto: RequestBookingDestinationChangeDto) {
    const booking = await this.loadForPassenger(bookingId, passengerId);
    this.assertChangeable(booking);
    const quote = await this.buildQuote(booking, dto);
    if (dto.confirmedPassengerAmount !== quote.passengerAmount) {
      throw new ConflictException({
        code: 'BOOKING_DESTINATION_FARE_CHANGED',
        message: 'Le prix estimé a changé. Vérifiez le nouveau montant puis confirmez à nouveau.',
        quote,
      });
    }

    const now = new Date();
    const saved = await this.dataSource.transaction(async manager => {
      const current = await manager.findOne(Booking, { where: { id: bookingId }, lock: { mode: 'pessimistic_write' } });
      if (!current || current.passengerId !== passengerId) throw new NotFoundException('Réservation non trouvée.');
      const trip = await manager.findOne(Trip, { where: { id: current.tripId } });
      if (!trip) throw new NotFoundException('Trajet non trouvé.');
      current.trip = trip;
      this.assertChangeable(current);
      await this.expireStalePending(manager, bookingId);
      if (await manager.findOne(BookingDestinationChange, { where: { bookingId, status: ChangeStatus.PENDING_DRIVER } })) {
        throw new ConflictException('Une demande de changement de destination attend déjà la réponse du conducteur.');
      }
      this.assertQuoteStillCurrent(current, trip, quote);

      const change = manager.create(BookingDestinationChange, {
        bookingId,
        tripId: current.tripId,
        passengerId,
        driverId: trip.driverId,
        status: ChangeStatus.PENDING_DRIVER,
        previousDestination: current.passengerDestination ?? trip.arrivalLocation ?? null,
        previousDestinationReference: current.passengerDestinationReference ?? null,
        previousDestinationPoint: current.passengerDestinationPoint ?? trip.arrivalPoint!,
        proposedDestination: dto.destination.trim(),
        proposedDestinationReference: dto.destinationReference?.trim() || null,
        proposedDestinationPoint: quote.proposedDestinationPoint,
        quoteLocation: quote.quoteLocation,
        quoteLocationUpdatedAt: quote.quoteLocationUpdatedAt,
        previousGrossAmount: quote.currentGrossAmount,
        previousPassengerAmount: quote.currentPassengerAmount,
        proposedGrossAmount: quote.grossAmount,
        proposedPassengerAmount: quote.passengerAmount,
        proposedSubsidyAmount: quote.subsidyAmount,
        pricePerKilometer: quote.pricePerKilometer,
        originalRouteMeters: quote.originalRouteMeters,
        travelledRouteMeters: quote.travelledRouteMeters,
        oldRemainingRouteMeters: quote.oldRemainingRouteMeters,
        newRemainingRouteMeters: quote.newRemainingRouteMeters,
        proposedRouteMeters: quote.newRouteMeters,
        currency: quote.currency,
        expiresAt: new Date(now.getTime() + DESTINATION_CHANGE_QUOTE_TTL_MS),
        respondedAt: null,
        respondedByDriverId: null,
        rejectionReason: null,
      });
      const persisted = await manager.save(change);
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-destination-change:${persisted.id}:requested`,
        userId: trip.driverId,
        title: 'Demande de changement de destination',
        body: `Le passager demande une nouvelle destination : ${dto.destination.trim()}. Nouveau prix : ${formatDestinationChangeAmount(quote.passengerAmount)} FC. Confirmez ou refusez dans le détail du trajet.`,
        data: {
          type: 'booking_destination_change_requested',
          bookingId,
          tripId: current.tripId,
          destinationChangeId: persisted.id,
          role: 'driver',
          proposedPassengerAmount: quote.passengerAmount,
          currency: quote.currency,
        },
      });
      return persisted;
    });
    await this.bookingsService.invalidateManualRideCaches(bookingId);
    return saved;
  }

  async read(bookingId: string, viewerId: string) {
    const booking = await this.bookingsRepository.findOne({ where: { id: bookingId }, relations: ['trip'] });
    if (!booking) throw new NotFoundException('Réservation non trouvée.');
    if (booking.passengerId !== viewerId && booking.trip?.driverId !== viewerId) throw new ForbiddenException();
    await this.expireStalePending(this.changesRepository.manager, bookingId);
    return this.changesRepository.findOne({ where: { bookingId }, order: { createdAt: 'DESC', id: 'DESC' } });
  }

  async decide(bookingId: string, driverId: string, dto: DecideBookingDestinationChangeDto) {
    const result = await this.dataSource.transaction(async manager => {
      // Same gate as booking creation, before any row lock: nobody joins the trip while its arrival is decided.
      const tripId = (await manager.findOne(Booking, { where: { id: bookingId }, select: { id: true, tripId: true } }))?.tripId;
      if (tripId) await lockTripBookingCreation(manager, tripId);
      // Consistent with ride declarations / arrival assistance: trip, then booking.
      const trip = tripId ? await manager.findOne(Trip, { where: { id: tripId }, lock: { mode: 'pessimistic_write' } }) : null;
      const booking = await manager.findOne(Booking, { where: { id: bookingId }, lock: { mode: 'pessimistic_write' } });
      if (!booking) throw new NotFoundException('Réservation non trouvée.');
      if (!trip || trip.driverId !== driverId) throw new ForbiddenException('Seul le conducteur de ce trajet peut répondre.');
      const change = await manager.findOne(BookingDestinationChange, {
        where: { bookingId, status: ChangeStatus.PENDING_DRIVER },
        order: { createdAt: 'DESC', id: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!change) throw new NotFoundException('Aucune demande de changement de destination en attente.');
      const now = new Date();
      if (change.expiresAt.getTime() <= now.getTime() || !this.quoteLocationStillFresh(change, trip, now)) {
        change.status = ChangeStatus.EXPIRED;
        change.respondedAt = now;
        change.respondedByDriverId = driverId;
        const expired = await manager.save(change);
        await enqueueTransactionalNotification(manager, {
          eventKey: `booking-destination-change:${change.id}:expired`,
          userId: booking.passengerId,
          title: 'Estimation de destination expirée',
          body: 'La position du véhicule a changé. Actualisez le trajet pour obtenir un nouveau prix avant de refaire la demande.',
          data: { type: 'booking_destination_change_expired', bookingId, tripId: booking.tripId, destinationChangeId: change.id, role: 'passenger' },
        });
        return { change: expired, applied: false };
      }
      booking.trip = trip;
      this.assertChangeable(booking);
      if (
        Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? 0) !== Number(change.previousGrossAmount) ||
        Number(booking.paymentAmount ?? 0) !== Number(change.previousPassengerAmount) ||
        !this.samePoint(booking.passengerDestinationPoint ?? trip.arrivalPoint, change.previousDestinationPoint)
      ) {
        throw new ConflictException('Le trajet ou son prix a changé. Le passager doit refaire sa demande.');
      }

      change.respondedAt = now;
      change.respondedByDriverId = driverId;
      if (!dto.accept) {
        change.status = ChangeStatus.REJECTED;
        change.rejectionReason = dto.reason?.trim() || null;
        const rejected = await manager.save(change);
        await enqueueTransactionalNotification(manager, {
          eventKey: `booking-destination-change:${change.id}:rejected`,
          userId: booking.passengerId,
          title: 'Changement de destination refusé',
          body: dto.reason?.trim() ? `Le conducteur a refusé le changement : ${dto.reason.trim()}` : 'Le conducteur a refusé le changement de destination. La destination et le prix initiaux restent inchangés.',
          data: { type: 'booking_destination_change_rejected', bookingId, tripId: booking.tripId, destinationChangeId: change.id, role: 'passenger' },
        });
        return { change: rejected, applied: false };
      }

      change.status = ChangeStatus.ACCEPTED;
      booking.passengerDestination = change.proposedDestination;
      booking.passengerDestinationReference = change.proposedDestinationReference;
      booking.passengerDestinationPoint = change.proposedDestinationPoint;
      booking.grossPaymentAmount = Number(change.proposedGrossAmount);
      booking.paymentAmount = Number(change.proposedPassengerAmount);
      booking.zwangaSubsidyAmount = Number(change.proposedSubsidyAmount);
      // Same convention as applyBookingSubsidy: the stored rate is the effective passenger share.
      if (booking.firstTripSubsidyApplied && booking.grossPaymentAmount > 0) {
        booking.passengerPaymentRate = booking.paymentAmount / booking.grossPaymentAmount;
      }
      booking.destinationProximityNotified = false;
      booking.passengerDestinationApproachNotifiedAt = null;
      await manager.save(Booking, booking);
      // This receipt belongs to the old destination. The column is update:false
      // on ordinary saves; invalidate it explicitly in the same transaction.
      await manager.query('UPDATE bookings SET "arrivalPrompt" = NULL WHERE id = $1', [bookingId]);
      booking.arrivalPrompt = null;
      const accepted = await manager.save(change);
      // A ride ordered by this passenger alone ends where they get off. Its arrival follows them: automatic
      // completion reads the trip arrival and would otherwise end the ride when passing the previous destination.
      const followsPassenger = Boolean(trip.tripRequestId) && await manager.count(Booking, { where: {
        tripId: booking.tripId, id: Not(bookingId),
        status: In([BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.BOARDING_UNCERTAIN, BookingStatus.COMPLETED]),
      } }) === 0;
      await manager.createQueryBuilder().update(Trip).set({
        updatedAt: () => 'CURRENT_TIMESTAMP',
        ...(followsPassenger ? {
          arrivalLocation: change.proposedDestination,
          arrivalReference: change.proposedDestinationReference,
          arrivalPoint: change.proposedDestinationPoint,
          destinationApproachNotifiedAt: null,
          destinationReachedAt: null,
        } : {}),
      }).where('id = :tripId', { tripId: booking.tripId }).execute();
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-destination-change:${change.id}:accepted`,
        userId: booking.passengerId,
        title: 'Nouvelle destination confirmée',
        body: `Le conducteur a accepté la nouvelle destination. Le nouveau prix est de ${formatDestinationChangeAmount(change.proposedPassengerAmount)} FC, à régler selon le moyen de paiement choisi à l’arrivée.`,
        data: {
          type: 'booking_destination_change_accepted',
          bookingId,
          tripId: booking.tripId,
          destinationChangeId: change.id,
          role: 'passenger',
          passengerDestination: change.proposedDestination,
          proposedPassengerAmount: Number(change.proposedPassengerAmount),
          currency: change.currency,
        },
      });
      return { change: accepted, applied: true };
    });
    if (result.applied) await this.bookingsService.invalidateManualRideCaches(bookingId);
    return result.change;
  }

  async cancel(bookingId: string, passengerId: string) {
    const change = await this.dataSource.transaction(async manager => {
      const booking = await manager.findOne(Booking, { where: { id: bookingId }, lock: { mode: 'pessimistic_write' } });
      if (!booking || booking.passengerId !== passengerId) throw new NotFoundException('Réservation non trouvée.');
      const pending = await manager.findOne(BookingDestinationChange, {
        where: { bookingId, status: ChangeStatus.PENDING_DRIVER },
        order: { createdAt: 'DESC', id: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending) throw new NotFoundException('Aucune demande de changement en attente.');
      pending.status = ChangeStatus.CANCELLED;
      pending.respondedAt = new Date();
      const saved = await manager.save(pending);
      await enqueueTransactionalNotification(manager, {
        eventKey: `booking-destination-change:${pending.id}:cancelled`,
        userId: pending.driverId,
        title: 'Demande de destination annulée',
        body: 'Le passager a retiré sa demande de changement de destination. Le trajet et son prix restent inchangés.',
        data: { type: 'booking_destination_change_cancelled', bookingId, tripId: booking.tripId, destinationChangeId: pending.id, role: 'driver' },
      });
      return saved;
    });
    await this.bookingsService.invalidateManualRideCaches(bookingId);
    return change;
  }

  /** An unanswered request must not block the passenger from asking again. */
  private async expireStalePending(manager: EntityManager, bookingId: string) {
    await manager.createQueryBuilder().update(BookingDestinationChange)
      .set({ status: ChangeStatus.EXPIRED, respondedAt: () => 'CURRENT_TIMESTAMP' })
      .where('"bookingId" = :bookingId AND status = :status AND "expiresAt" <= CURRENT_TIMESTAMP', { bookingId, status: ChangeStatus.PENDING_DRIVER })
      .execute();
  }

  private async loadForPassenger(bookingId: string, passengerId: string) {
    const booking = await this.bookingsRepository.findOne({ where: { id: bookingId, passengerId }, relations: ['trip'] });
    if (!booking) throw new NotFoundException('Réservation non trouvée.');
    if (booking.isGuestRide) throw new ForbiddenException('La destination ne peut pas être modifiée à distance.');
    return booking;
  }

  private assertChangeable(booking: Booking) {
    const trip = booking.trip;
    if (
      !trip || trip.status !== TripStatus.ACTIVE || booking.status !== BookingStatus.ACCEPTED ||
      !(booking.pickedUp || booking.pickedUpConfirmedByPassenger || booking.pickedUpAt || booking.pickedUpConfirmedAt) ||
      booking.droppedOff || booking.droppedOffConfirmedByPassenger || booking.droppedOffAt || booking.droppedOffConfirmedAt
    ) {
      throw new BadRequestException('La destination ne peut être modifiée que pour une réservation acceptée, embarquée et encore en cours.');
    }
    if (booking.interruptionFareLocked || booking.mixedPaymentAt || booking.tokenCashFallbackAt || booking.cashReceivedAt ||
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED || booking.paymentStatus === BookingPaymentStatus.INITIATED ||
      booking.paymentTransactionId || booking.paymentReference || booking.paidAt) {
      throw new ConflictException('La destination ne peut plus être modifiée après le démarrage ou la confirmation du règlement.');
    }
    if (!trip.driverId) throw new BadRequestException('Le conducteur du trajet est introuvable.');
  }

  private async buildQuote(booking: Booking, dto: PreviewBookingDestinationChangeDto) {
    const trip = booking.trip;
    const origin = booking.passengerOriginPoint ?? trip.departurePoint;
    const oldDestination = booking.passengerDestinationPoint ?? trip.arrivalPoint;
    const quoteLocation = trip.currentLocation;
    const quoteLocationUpdatedAt = trip.lastLocationUpdateAt;
    const proposedCoordinate = normalizeCoordinateForTrip(dto.coordinates.latitude, dto.coordinates.longitude, trip);
    const proposedDestinationPoint = buildPointFromCoordinate(proposedCoordinate);
    if (!proposedDestinationPoint) throw new BadRequestException('Les coordonnées de la nouvelle destination sont invalides ou hors zone.');
    if (!origin || !oldDestination) {
      throw new BadRequestException('Les points de cette course sont indisponibles. Actualisez la course avant de réessayer.');
    }
    if (!quoteLocation || !quoteLocationUpdatedAt ||
      !isFreshLocationTimestamp(quoteLocationUpdatedAt, new Date(), LIVE_LOCATION_FRESHNESS_MS)) {
      throw new BadRequestException('Position du conducteur non actualisée. Demandez-lui de réactiver le suivi GPS, puis réessayez.');
    }

    const [travelledRouteMeters, oldRemainingRouteMeters, newRemainingRouteMeters] = await Promise.all([
      this.routeDistanceMeters(origin, quoteLocation),
      this.routeDistanceMeters(quoteLocation, oldDestination),
      this.routeDistanceMeters(quoteLocation, proposedDestinationPoint),
    ]);
    const currentGrossAmount = Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? Number(trip.pricePerSeat ?? 0) * booking.numberOfSeats);
    const currentPassengerAmount = Number(booking.paymentAmount ?? currentGrossAmount);
    const fare = calculateDestinationChangeFare({
      currentGrossAmount,
      currentPassengerAmount,
      numberOfSeats: Number(booking.numberOfSeats),
      travelledRouteMeters,
      oldRemainingRouteMeters,
      newRemainingRouteMeters,
      firstTripSubsidyApplied: Boolean(booking.firstTripSubsidyApplied),
      passengerPaymentRate: booking.passengerPaymentRate == null ? null : Number(booking.passengerPaymentRate),
      waitingFeeAmount: Number(booking.waitingFeeAmount ?? 0),
    });
    return {
      ...fare,
      bookingId: booking.id,
      proposedDestination: dto.destination.trim(),
      proposedDestinationReference: dto.destinationReference?.trim() || null,
      proposedDestinationPoint,
      previousDestinationPoint: oldDestination,
      quoteLocation,
      quoteLocationUpdatedAt,
      expiresAt: new Date(Date.now() + DESTINATION_CHANGE_QUOTE_TTL_MS),
    };
  }

  private async routeDistanceMeters(origin: Point, destination: Point): Promise<number> {
    const start = pointToCoordinate(origin);
    const end = pointToCoordinate(destination);
    if (!start || !end) throw new BadRequestException('Un point de route est invalide.');
    const response = await this.googleMaps.getDirections({
      origin: { lat: start.latitude, lng: start.longitude },
      destination: { lat: end.latitude, lng: end.longitude },
      mode: TravelMode.DRIVING,
      region: 'CD',
    }).catch((error: unknown) => {
      // A provider outage is not a server bug: nothing was changed, the passenger can retry.
      if (error instanceof BadRequestException) throw error;
      throw new ServiceUnavailableException({
        code: 'BOOKING_DESTINATION_ROUTE_UNAVAILABLE',
        message: 'L’itinéraire ne peut pas être calculé pour le moment. La destination et le prix n’ont pas été modifiés. Réessayez dans quelques instants.',
      });
    });
    const legs = response.routes?.[0]?.legs ?? [];
    const meters = legs.reduce((sum, leg) => sum + Number(leg.distance ?? 0), 0);
    if (!legs.length || !Number.isFinite(meters) || meters <= 0) {
      throw new BadRequestException('L’itinéraire ne peut pas être estimé maintenant. La destination et le prix n’ont pas été modifiés.');
    }
    return Math.round(meters);
  }

  private assertQuoteStillCurrent(booking: Booking, trip: Trip, quote: Awaited<ReturnType<BookingDestinationChangesService['buildQuote']>>) {
    const grossAmount = Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? Number(trip.pricePerSeat ?? 0) * booking.numberOfSeats);
    if (
      grossAmount !== quote.currentGrossAmount ||
      Number(booking.paymentAmount ?? grossAmount) !== quote.currentPassengerAmount ||
      !this.samePoint(booking.passengerDestinationPoint ?? trip.arrivalPoint, quote.previousDestinationPoint)
    ) {
      throw new ConflictException('Le trajet ou son prix a changé. Actualisez puis refaites la demande.');
    }
    if (!this.quoteLocationStillFresh({ quoteLocation: quote.quoteLocation, quoteLocationUpdatedAt: quote.quoteLocationUpdatedAt } as BookingDestinationChange, trip, new Date())) {
      throw new ConflictException('Le véhicule a avancé depuis le calcul du prix. Actualisez le trajet et confirmez le nouveau montant.');
    }
  }

  private quoteLocationStillFresh(change: Pick<BookingDestinationChange, 'quoteLocation' | 'quoteLocationUpdatedAt'>, trip: Trip, now: Date) {
    if (!trip.currentLocation || !trip.lastLocationUpdateAt ||
      !isFreshLocationTimestamp(trip.lastLocationUpdateAt, now, LIVE_LOCATION_FRESHNESS_MS) ||
      now.getTime() - new Date(change.quoteLocationUpdatedAt).getTime() > MAX_ACTIVE_ROUTE_CHANGE_AGE_MS) return false;
    const drift = calculatePointDistanceMeters(change.quoteLocation, trip.currentLocation);
    return drift !== null && drift <= DESTINATION_CHANGE_MAX_LOCATION_DRIFT_METERS;
  }

  private samePoint(first?: Point | null, second?: Point | null) {
    const a = pointToCoordinate(first);
    const b = pointToCoordinate(second);
    if (!a || !b) return a === b;
    const distance = calculatePointDistanceMeters(first, second);
    return distance !== null && distance <= 10;
  }
}
