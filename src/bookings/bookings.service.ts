import {
  BookingPaymentsService,
  type BookingPaymentEffects,
} from './payments/booking-payments.service';
import { ensureBookingCanBePaid } from './payments/booking-payment.policy';
import type {
  BookingPaymentResponse,
  BookingFlexPayCallbackResponse,
} from './payments/booking-payment.model';
export type {
  BookingPaymentResponse,
  BookingFlexPayCallbackResponse,
} from './payments/booking-payment.model';
import { AutomaticRideProgressService } from './progression/automatic-ride-progress.service';
import { RideAwarenessService } from './progression/ride-awareness.service';
import { AutomaticRideEffectsService, type AutomaticRideEffectSteps } from './progression/automatic-ride-effects.service';
import { RideProgressNotificationsService } from './notifications/ride-progress-notifications.service';
import { RideAlertChanges } from '../notifications/ride-alert-changes';
import { enqueueTransactionalNotification } from '../notifications/transactional-notification';
import { AutomaticBoardingService } from './progression/automatic-boarding.service';
import { AutomaticBoardingAbsenceService } from './progression/automatic-boarding-absence.service';
import { AutomaticTripCompletionService } from './progression/automatic-trip-completion.service';
import type { AutomaticPickupContext } from './progression/automatic-boarding.model';
import { AutomaticDropoffService } from './progression/automatic-dropoff.service';
import type { AutomaticRideProgressEvent, AutomaticRideProgressResult, AutomaticRideProgressOptions } from './progression/automatic-ride-progress.model';
import { calculatePointDistanceMeters } from './progression/ride-progress-geometry';
import { TrackingStateChangedException } from '../common/tracking-state-changed.exception';
import { CancelBookingService } from './commands/cancel-booking.service';
import { CreateBookingService } from './commands/create-booking.service';
import {
  TypeOrmBookingCreationRepository,
  type TransactionalBookingSelection,
} from './repositories/typeorm-booking-creation.repository';
import {
  calculateBookingPaymentAmount,
  resolveBookingGrossPaymentAmount,
  resetFirstTripSubsidyReservation,
  releaseFirstTripSubsidyReservation,
} from './booking-fare.policy';
import {
  applyBookingSubsidy,
  canReserveBookingSubsidy,
  isBookingSubsidyReserved,
  subsidyEnabled,
  subsidyPassengerRate,
  tripPaymentCurrency,
  RELEASED_SUBSIDY_STATUSES,
  type BookingFareBreakdown,
} from './booking-subsidy.policy';
import { ChangeBookingStatusService } from './commands/change-booking-status.service';
import { canContactBookingDriver } from './booking-response';
import { completePaidRequestTransaction } from './paid-request-completion';
import { persistPassengerLocation } from '../tracking/persist-tracking-location';
import { readPassengerTrackingBooking } from '../tracking/read-tracking-location';
import { trustedContactMessagesEnabled } from '../safety/trusted-contact-policy';
import { TOKEN_VALUE_CDF } from '../wallet/token-value.policy';
import { runExclusiveMaintenanceJob } from '../common/exclusive-maintenance-job';
import { scanFinancialIntegrity } from '../wallet/financial-integrity-scan';
import { finishEmptyPrivateTrip } from './private-trip-cancellation';
import { lockTripBookingCreation } from './bookable-trip-transaction';
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Logger,
  ForbiddenException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import type { RideStage } from '../ride-declarations/ride-declaration.model';
import { hasRideDispute } from '../ride-declarations/ride-declaration.model';
import { releaseDropoffSeats } from './release-dropoff-seats';
import { assertPassengerCanConfirmRide } from '../ride-declarations/ride-confirmation-mode';
import { canPayNearArrival, EARLY_PAYMENT_DISTANCE_METERS } from './near-arrival-payment';
import { hasArrivalPaymentEvidence } from './payments/arrival-payment-evidence';
import type { HistoryPageQuery } from '../common/history-page';
import { BookingReadsService } from './queries/booking-reads.service';
import {
  DataSource,
  EntityManager,
  Repository,
  In,
  IsNull,
  Not,
} from 'typeorm';
import type { FindOptionsWhere, Point } from 'typeorm';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from './entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import {
  DriverTripInterruptionRequest,
  PassengerTripInterruptionRequest,
  TripInterruptionReason,
  TripInterruptionStatus,
} from '../trips/entities/trip-interruption.entity';
import { RequestTripInterruptionDto } from '../trips/dto/trip-interruption.dto';
import { calculateInterruptionFare, InterruptionFareQuote, MINIMUM_INTERRUPTION_FARE_CDF } from './interruption-fare';
import { capturePassengerInterruptionEvidence, assertPassengerInterruptionEvidence, freshInterruptionFix } from './passenger-interruption-evidence';
import { User } from '../users/entities/user.entity';
import { KycStatus } from '../users/entities/kyc-document.entity';
import {
  CreateBookingDto,
  ConfirmDropoffDto,
  UpdateBookingStatusDto,
  ReportBookingProblemDto,
  UpdatePassengerLocationDto,
} from './dto/booking.dto';
import {
  FlexPayCallbackDto,
  InitiatePaymentDto,
} from '../payments/dto/payment.dto';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { PaymentsService } from '../payments/payments.service';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { WalletService } from '../wallet/wallet.service';
import { WalletLedgerEntry, WalletLedgerEntryType } from '../wallet/entities/wallet-ledger-entry.entity';
import {
  DriverSettlementsService,
  type DriverTripRevenueSummary,
} from '../driver-settlements/driver-settlements.service';
import { ReferralsService } from '../referrals/referrals.service';
import { CacheService } from '../common/services/cache.service';
import { LocationHistoryService } from '../common/services/location-history.service';
import { NotificationService } from '../notifications/notifications.service';
import { FileUploadService } from '../common/services/file-upload.service';
import { MessagingService } from '../messaging/messaging.service';
import { SafetyService } from '../safety/safety.service';
import { SendWhatsAppNotificationDto } from './dto/send-whatsapp-notification.dto';
import { GoogleMapsService } from '../google-maps/google-maps.service';
import { TravelMode } from '../google-maps/dto/google-maps.dto';
import {
  buildPointFromCoordinate,
  isCoordinateAllowedForTrip,
  isFreshLocationTimestamp,
  LIVE_LOCATION_FRESHNESS_MS,
  normalizeLocationRecordedAt,
  normalizeCoordinateForTrip,
  normalizeLatLngCoordinate,
  pointToCoordinate,
} from '../common/utils/tracking-coordinates';


export type { AutomaticRideProgressEvent, AutomaticRideProgressResult } from './progression/automatic-ride-progress.model';

@Injectable()
export class BookingsService implements OnModuleInit {
  private readonly logger = new Logger(BookingsService.name);
  private readonly CACHE_TTL = 180; // 3 minutes
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly BOOKING_RELATED_ENTITY_TYPE = 'booking';
  private readonly FIRST_TRIP_SUBSIDY_RELEASED_STATUSES =
    RELEASED_SUBSIDY_STATUSES;
  private financialReconciliationRunning = false;

  constructor(
    @InjectRepository(Booking)
    private bookingRepository: Repository<Booking>,
    @InjectRepository(Trip)
    private tripRepository: Repository<Trip>,
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(PassengerTripInterruptionRequest)
    private passengerTripInterruptionRepository: Repository<PassengerTripInterruptionRequest>,
    @InjectRepository(DriverTripInterruptionRequest)
    private driverTripInterruptionRepository: Repository<DriverTripInterruptionRequest>,
    private cacheService: CacheService,
    private notificationService: NotificationService,
    private fileUploadService: FileUploadService,
    private messagingService: MessagingService,
    private safetyService: SafetyService,
    private googleMapsService: GoogleMapsService,
    private configService: ConfigService,
    private paymentsService: PaymentsService,
    private walletService: WalletService,
    private driverSettlementsService: DriverSettlementsService,
    private referralsService: ReferralsService,
    private locationHistoryService: LocationHistoryService,
    private readonly dataSource: DataSource,
    private readonly reads: BookingReadsService,
    private readonly cancellations: CancelBookingService,
    private readonly decisions: ChangeBookingStatusService,
    private readonly creation: CreateBookingService,
    private readonly creationRepository: TypeOrmBookingCreationRepository,
    private readonly automaticProgress: AutomaticRideProgressService,
    private readonly automaticDropoff: AutomaticDropoffService,
    private readonly automaticBoarding: AutomaticBoardingService,
    private readonly automaticAbsence: AutomaticBoardingAbsenceService,
    private readonly automaticCompletion: AutomaticTripCompletionService,
    private readonly awareness: RideAwarenessService,
    private readonly rideNotifications: RideProgressNotificationsService,
    private readonly automaticEffects: AutomaticRideEffectsService,
    private readonly bookingPayments: BookingPaymentsService,
    @Optional() private readonly rideAlertChanges?: RideAlertChanges,
  ) {}

  onModuleInit() {
    this.paymentsService.registerSettlement?.(
      PaymentPurpose.TRIP_BOOKING,
      async (payment) => {
        const booking = await this.findBookingForPayment(payment);
        await this.applyPaymentToBooking(booking, payment);
      },
    );
  }

  /**
   * Repairs only settlements for which an immutable booking debit already
   * exists. It never creates a new passenger debit in the background.
   */
  async reconcileTokenTripSettlements(): Promise<{
    inspected: number;
    repaired: number;
    failed: number;
    unsafeAnomalies: number;
    walletBalanceMismatches: number;
  }> {
    if (this.financialReconciliationRunning) {
      return {
        inspected: 0,
        repaired: 0,
        failed: 0,
        unsafeAnomalies: 0,
        walletBalanceMismatches: 0,
      };
    }

    this.financialReconciliationRunning = true;
    try {
      return (
        (await runExclusiveMaintenanceJob(
          this.dataSource,
          'token-settlement-reconciliation',
          300_000,
          async (assertLease) => {
            const candidates = (await this.dataSource.query(
              `
          SELECT DISTINCT b.id
          FROM bookings b
          INNER JOIN wallet_ledger_entries debit
            ON debit."relatedEntityType" = $1
           AND debit."relatedEntityId" = b.id
           AND debit.type = $2
          LEFT JOIN driver_earnings earning
            ON earning."bookingId" = b.id
          WHERE b."paymentMode" = $3
            AND b.status = $4
            AND NOT EXISTS (
              SELECT 1
              FROM wallet_ledger_entries refund
              WHERE refund."relatedEntityType" = $1
                AND refund."relatedEntityId" = b.id
                AND refund.type = $5
            )
            AND (b."paymentStatus" <> $6 OR earning.id IS NULL)
          ORDER BY b.id
          LIMIT 50
        `,
              [
                this.BOOKING_RELATED_ENTITY_TYPE,
                'booking_payment',
                TripPaymentMode.POINTS,
                BookingStatus.COMPLETED,
                'booking_refund',
                BookingPaymentStatus.SUCCEEDED,
              ],
            )) as Array<{ id: string }>;

            let repaired = 0;
            let failed = 0;
            for (const candidate of candidates) {
              assertLease();
              try {
                const booking = await this.bookingRepository.findOne({
                  where: { id: candidate.id },
                  relations: ['trip'],
                });
                if (!booking?.trip) {
                  failed += 1;
                  continue;
                }
                await this.capturePointsPaymentForBooking(
                  booking,
                  booking.trip,
                  true,
                );
                repaired += 1;
              } catch (error) {
                failed += 1;
                this.logger.error(
                  `TOKEN_SETTLEMENT_RECONCILIATION_FAILED bookingId=${candidate.id} reason=${
                    error instanceof Error ? error.message : String(error)
                  }`,
                );
              }
            }

            const { unsafeAnomalies, walletBalanceMismatches } =
              await scanFinancialIntegrity(this.dataSource, assertLease);

            if (unsafeAnomalies > 0) {
              this.logger.error(
                `FINANCIAL_INVARIANT_VIOLATION pointsBookingsSucceededWithoutDebit=${unsafeAnomalies}; automatic debit intentionally disabled`,
              );
            }
            if (walletBalanceMismatches > 0) {
              this.logger.error(
                `FINANCIAL_INVARIANT_VIOLATION walletBalanceLedgerMismatches=${walletBalanceMismatches}; automatic balance rewrite intentionally disabled`,
              );
            }
            if (candidates.length > 0) {
              this.logger.warn(
                `TOKEN_SETTLEMENT_RECONCILIATION inspected=${candidates.length} repaired=${repaired} failed=${failed}`,
              );
            }

            return {
              inspected: candidates.length,
              repaired,
              failed,
              unsafeAnomalies,
              walletBalanceMismatches,
            };
          },
        )) ?? {
          inspected: 0,
          repaired: 0,
          failed: 0,
          unsafeAnomalies: 0,
          walletBalanceMismatches: 0,
        }
      );
    } finally {
      this.financialReconciliationRunning = false;
    }
  }

  private buildPointFromLatLng(
    latitude: number,
    longitude: number,
  ): Point | null {
    const coordinate = normalizeLatLngCoordinate(latitude, longitude);
    return buildPointFromCoordinate(coordinate);
  }

  private pointToLatLng(
    point?: Point | null,
  ): { latitude: number; longitude: number } | null {
    return pointToCoordinate(point);
  }

  private calculatePointDistanceMeters(
    first?: Point | null,
    second?: Point | null,
  ): number | null {
    return calculatePointDistanceMeters(first, second);
  }

  private async getAcceptedSeatCount(
    tripId: string,
    manager?: EntityManager,
    excludedBookingId?: string,
  ): Promise<number> {
    const repository = manager
      ? manager.getRepository(Booking)
      : this.bookingRepository;
    const query = repository
      .createQueryBuilder('booking')
      .select('COALESCE(SUM(booking.numberOfSeats), 0)', 'seats')
      .where('booking.tripId = :tripId', { tripId })
      .andWhere('booking.status = :status', {
        status: BookingStatus.ACCEPTED,
      });

    if (excludedBookingId) {
      query.andWhere('booking.id != :excludedBookingId', {
        excludedBookingId,
      });
    }

    const result = await query.getRawOne<{ seats: string | number | null }>();
    return Number(result?.seats ?? 0);
  }

  private async hasApprovedPassengerKyc(
    passengerId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    const userRepository = manager
      ? manager.getRepository(User)
      : this.userRepository;
    const passenger = await userRepository.findOne({
      where: { id: passengerId },
      relations: ['kycDocuments'],
    });

    return Boolean(
      passenger?.kycDocuments?.some(
        (document) => document.status === KycStatus.APPROVED,
      ),
    );
  }

  private async ensurePassengerKycApprovedForTrip(
    trip: Pick<Trip, 'id' | 'requiresPassengerKyc'> | null | undefined,
    passengerId: string,
    context: { tripId: string; bookingId?: string; message: string },
    manager?: EntityManager,
  ): Promise<void> {
    if (!trip?.requiresPassengerKyc) {
      return;
    }

    if (await this.hasApprovedPassengerKyc(passengerId, manager)) {
      return;
    }

    throw new BadRequestException({
      error: 'Vérification d’identité du passager requise',
      code: 'PASSENGER_KYC_REQUIRED',
      message: context.message,
      action: 'complete_kyc',
      tripId: context.tripId,
      bookingId: context.bookingId,
    });
  }

  private async recalculateAvailableSeatsForTrip(
    tripId: string,
    manager?: EntityManager,
  ): Promise<number> {
    const tripRepository = manager
      ? manager.getRepository(Trip)
      : this.tripRepository;
    const trip = await tripRepository.findOne({ where: { id: tripId } });

    if (!trip) {
      throw new NotFoundException('Trajet non trouvé');
    }

    if (trip.totalSeats === null || trip.totalSeats === undefined) {
      return trip.availableSeats;
    }

    const acceptedSeats = await this.getAcceptedSeatCount(tripId, manager);
    const availableSeats = Math.max(0, trip.totalSeats - acceptedSeats);

    if (trip.availableSeats !== availableSeats) {
      await tripRepository.update(trip.id, { availableSeats });
    }

    return availableSeats;
  }

  private async updateStatusTransactionally(
    bookingId: string,
    driverId: string,
    updateStatusDto: UpdateBookingStatusDto,
    invitationOnly = false,
  ): Promise<Booking> {
    const updatedBooking = await this.decisions.execute(
      bookingId,
      driverId,
      updateStatusDto,
      invitationOnly,
    );

    if (
      updateStatusDto.status === BookingStatus.CANCELLED ||
      updateStatusDto.status === BookingStatus.REJECTED
    ) {
      await this.refundPointsPaymentIfNeeded(updatedBooking);
    }

    if (updateStatusDto.status === BookingStatus.COMPLETED) {
      await this.settlePaymentAfterArrival(updatedBooking);
    }

    await this.invalidateBookingCaches(updatedBooking);
    if (updateStatusDto.status === BookingStatus.ACCEPTED) {
      await this.cacheService.del(CacheService.getTripsListKey('all'));
    }

    this.logger.log(
      `Booking ${bookingId} status updated to ${updateStatusDto.status} successfully`,
    );
    return updatedBooking;
  }

  private isFreshLocationUpdate(
    updatedAt?: Date | string | null,
    now = new Date(),
  ): boolean {
    return isFreshLocationTimestamp(
      updatedAt,
      now,
      this.AUTO_PROGRESS_LOCATION_FRESHNESS_MS,
    );
  }

  async create(
    passengerId: string,
    createBookingDto: CreateBookingDto,
    // Internal compatibility bridge; all hooks share the creation transaction.
    sharedSelection?: TransactionalBookingSelection,
    linkedGuest = false,
  ): Promise<Booking> {
    const savedBooking = await this.creation.execute(
      passengerId,
      createBookingDto,
      sharedSelection
        ? this.creationRepository.forSelection(sharedSelection)
        : undefined,
      linkedGuest,
    );
    // Pending bookings do not consume seats; never overwrite a concurrent acceptance.
    await this.cacheService.del(
      CacheService.getBookingsByTripKey(createBookingDto.tripId),
    );
    await this.cacheService.del(
      CacheService.getBookingsByPassengerKey(passengerId),
    );
    await this.cacheService.del(
      CacheService.getTripKey(createBookingDto.tripId),
    );
    this.logger.log(
      `Booking created successfully: ${savedBooking.id} for passenger ${passengerId} on trip ${createBookingDto.tripId}.`,
    );
    // The existing transactional subscriber stores the invitation; workers send it.
    return savedBooking;
  }

  async findPassengerHistory(passengerId: string, options: HistoryPageQuery) {
    return this.reads.findPassengerHistory(passengerId, options);
  }

  async findMineForTrip(
    passengerId: string,
    tripId: string,
  ): Promise<Booking[]> {
    return this.reads.findMineForTrip(passengerId, tripId);
  }

  async findAllByPassenger(
    passengerId: string,
    activityOnly = false,
  ): Promise<Booking[]> {
    return this.reads.findAllByPassenger(passengerId, activityOnly);
  }

  async findAllByTrip(tripId: string, driverId: string): Promise<Booking[]> {
    return this.reads.findAllByTrip(tripId, driverId);
  }

  async findOneForViewer(id: string, viewerId: string): Promise<Booking> {
    return this.reads.findOneForViewer(id, viewerId);
  }

  /** Internal read; HTTP viewers must use findOneForViewer. */
  async findOne(id: string): Promise<Booking> {
    return this.reads.findOne(id);
  }

  async requestPassengerTripInterruption(
    bookingId: string,
    passengerId: string,
    dto: RequestTripInterruptionDto,
    guest = false,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (Boolean(booking.isGuestRide) !== guest) throw new ForbiddenException('Le suivi à distance ne permet pas d’interrompre le trajet.');
    if (booking.trip.status !== TripStatus.ACTIVE) {
      throw new BadRequestException(
        'Vous ne pouvez demander une interruption que pendant un trajet en cours',
      );
    }

    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(
        'Seule une réservation acceptée peut être interrompue',
      );
    }

    if (!this.hasBookingBeenPickedUpForRideProgress(booking)) {
      throw new BadRequestException(
        'Vous devez être à bord avant de demander une interruption',
      );
    }

    if (this.hasBookingBeenDroppedOffForTripEnd(booking)) {
      throw new BadRequestException('Cette réservation est déjà terminée');
    }

    const existingRequest =
      await this.passengerTripInterruptionRepository.findOne({
        where: {
          bookingId,
          status: TripInterruptionStatus.PENDING,
        },
      });

    if (existingRequest) {
      throw new BadRequestException(
        "Une demande d'interruption est déjà en attente",
      );
    }

    const request = this.passengerTripInterruptionRepository.create({
      tripId: booking.tripId,
      bookingId: booking.id,
      passengerId: booking.passengerId,
      reason: dto.reason ?? TripInterruptionReason.OTHER,
      note: dto.note ?? null,
      status: TripInterruptionStatus.PENDING,
      requestedLocation: this.buildInterruptionPoint(
        dto.coordinates,
        booking.trip,
      ),
      requestedAt: new Date(),
      confirmedAt: null,
      rejectedAt: null,
      cancelledAt: null,
      completedAt: null,
      confirmedByDriverId: null,
      rejectedByDriverId: null,
      rejectionReason: null,
    });

    await this.passengerTripInterruptionRepository.save(request);
    await this.invalidateBookingCaches(booking);
    await this.notifyDriverAboutPassengerInterruptionRequest(booking, request);

    return this.findOne(booking.id);
  }

  async cancelPassengerTripInterruption(
    bookingId: string,
    passengerId: string,
    requestId?: string,
    guest = false,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (Boolean(booking.isGuestRide) !== guest)
      throw new ForbiddenException('Seule la personne à bord peut retirer sa demande.');
    const request = await this.passengerTripInterruptionRepository.findOne({
      where: {
        bookingId,
        ...(requestId ? { id: requestId } : { status: TripInterruptionStatus.PENDING }),
      },
    });

    if (!request) {
      throw new NotFoundException("Aucune demande d'interruption en attente");
    }

    // Retrying a lost acknowledgement never cancels a replacement request.
    if (requestId && request.status === TripInterruptionStatus.CANCELLED) {
      await this.invalidateBookingCaches(booking);
      this.rideAlertChanges?.enqueue({ kind: 'booking', id: booking.id, terminal: false });
      return this.findOne(booking.id);
    }
    if (request.status !== TripInterruptionStatus.PENDING || booking.status !== BookingStatus.ACCEPTED ||
        booking.trip.status !== TripStatus.ACTIVE || this.hasBookingBeenDroppedOffForTripEnd(booking)) {
      throw new ConflictException('La demande a déjà été traitée. Actualisez la course.');
    }
    await this.dataSource.transaction(async manager => {
      await manager.query("SET LOCAL lock_timeout = '3s'");
      const cancelled = await manager.update(PassengerTripInterruptionRequest,
        { id: request.id, bookingId, status: TripInterruptionStatus.PENDING },
        { status: TripInterruptionStatus.CANCELLED, cancelledAt: new Date() });
      if (!cancelled.affected) throw new ConflictException('La demande a déjà été traitée. Actualisez la course.');
      // Persist once with the cancellation; no provider call while holding the row lock.
      await enqueueTransactionalNotification(manager, {
        eventKey: `passenger-interruption:${request.id}:cancelled`, userId: booking.trip.driverId,
        title: 'Demande d’arrêt annulée', body: 'Le passager a retiré sa demande d’arrêt. Le trajet continue.',
        data: { type: 'passenger_trip_interruption_cancelled', role: 'driver',
          bookingId, tripId: booking.tripId, requestId: request.id },
      });
    });
    await this.invalidateBookingCaches(booking);
    // Non-terminal hint: refresh both accounts without ringing or cancelling the ride.
    this.rideAlertChanges?.enqueue({ kind: 'booking', id: booking.id, terminal: false });

    return this.findOne(booking.id);
  }

  async confirmPassengerTripInterruption(
    bookingId: string,
    driverId: string,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (booking.trip.driverId !== driverId) {
      throw new ForbiddenException(
        "Vous n'êtes pas le conducteur de ce trajet",
      );
    }

    const request = await this.passengerTripInterruptionRepository.findOne({
      where: {
        bookingId,
        status: TripInterruptionStatus.PENDING,
      },
    });

    if (!request) {
      throw new NotFoundException("Aucune demande d'interruption en attente");
    }

    // Quote outside locks; both exit paths then serialize on trip -> booking -> request.
    const { quote, evidence } = await this.preparePassengerInterruptionFare(booking.id, booking.passengerId);
    const applied = await this.dataSource.transaction(async manager => {
      await manager.query("SET LOCAL lock_timeout = '3s'");
      await lockTripBookingCreation(manager, booking.tripId);
      const trip = await manager.findOne(Trip, { where: { id: booking.tripId }, lock: { mode: 'pessimistic_write' } });
      const current = await manager.findOne(Booking, { where: { id: booking.id }, lock: { mode: 'pessimistic_write' } });
      const pending = await manager.findOne(PassengerTripInterruptionRequest, {
        where: { id: request.id }, lock: { mode: 'pessimistic_write' },
      });
      if (!trip || trip.driverId !== driverId || !current || !pending) throw new NotFoundException('Course introuvable.');
      // A passenger declaration or a second driver tap may already have completed it.
      if (current.status === BookingStatus.COMPLETED && pending.status === TripInterruptionStatus.COMPLETED) return false;
      if (trip.status !== TripStatus.ACTIVE || current.status !== BookingStatus.ACCEPTED ||
          pending.status !== TripInterruptionStatus.PENDING || !this.hasBookingBeenPickedUpForRideProgress(current) ||
          this.hasBookingBeenDroppedOffForTripEnd(current) || current.activeStopStartedAt)
        throw new ConflictException('La course a changé. Actualisez avant de confirmer la dépose.');
      current.trip = trip;
      assertPassengerInterruptionEvidence(current, evidence);
      await this.applyDriverInterruptionFare(current, quote, manager);
      await releaseDropoffSeats(manager, trip, current.numberOfSeats);
      pending.status = TripInterruptionStatus.COMPLETED;
      pending.confirmedAt = new Date();
      pending.completedAt = pending.confirmedAt;
      pending.confirmedByDriverId = driverId;
      await manager.save(PassengerTripInterruptionRequest, pending);
      return true;
    });
    if (applied) {
      await this.cacheService.del(CacheService.getTripsListKey('all'));
      await this.settleDriverInterruptionFare(booking.id, quote.prepaidAmount);
    }
    await this.invalidateBookingCaches(booking);
    if (applied) await this.notifyPassengerAboutPassengerInterruptionDecision(booking, true);

    return this.findOne(booking.id);
  }

  async rejectPassengerTripInterruption(
    bookingId: string,
    driverId: string,
    reason?: string,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (booking.trip.driverId !== driverId) {
      throw new ForbiddenException(
        "Vous n'êtes pas le conducteur de ce trajet",
      );
    }

    const request = await this.passengerTripInterruptionRepository.findOne({
      where: {
        bookingId,
        status: TripInterruptionStatus.PENDING,
      },
    });

    if (!request) {
      throw new NotFoundException("Aucune demande d'interruption en attente");
    }

    const rejected = await this.passengerTripInterruptionRepository.update(
      { id: request.id, status: TripInterruptionStatus.PENDING },
      { status: TripInterruptionStatus.REJECTED, rejectedAt: new Date(), rejectedByDriverId: driverId, rejectionReason: reason ?? null },
    );
    if (!rejected.affected) throw new ConflictException('La demande a déjà été traitée. Actualisez la course.');
    await this.invalidateBookingCaches(booking);
    await this.notifyPassengerAboutPassengerInterruptionDecision(
      booking,
      false,
    );

    return this.findOne(booking.id);
  }

  async previewPassengerInterruptionFare(
    bookingId: string,
    passengerId: string,
    coordinates?: RequestTripInterruptionDto['coordinates'],
  ) {
    return (await this.preparePassengerInterruptionFare(bookingId, passengerId, coordinates)).quote;
  }

  private async readPassengerInterruptionBooking(bookingId: string, passengerId: string) {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip'],
    });
    if (!booking) throw new NotFoundException('Réservation non trouvée');
    if (
      booking.trip.status !== TripStatus.ACTIVE ||
      booking.status !== BookingStatus.ACCEPTED ||
      !this.hasBookingBeenPickedUpForRideProgress(booking) ||
      this.hasBookingBeenDroppedOffForTripEnd(booking)
    ) {
      throw new BadRequestException(
        'Le montant peut être estimé uniquement pendant votre trajet, après embarquement.',
      );
    }
    return booking;
  }

  /** Display only. No settlement evidence and no destination exit quote are created. */
  async estimatePassengerStop(bookingId: string, passengerId: string) {
    const booking = await this.readPassengerInterruptionBooking(bookingId, passengerId);
    const now = Date.now();
    const driver = freshInterruptionFix(booking.trip.currentLocation, booking.trip.lastLocationUpdateAt, now);
    const fix = driver ?? freshInterruptionFix(booking.passengerCurrentLocation, booking.passengerLastLocationUpdateAt, now);
    const waitingFeeAmount = this.chargedWaitingFee(booking);
    if (fix) {
      const quote = await this.calculatePassengerInterruptionQuote(booking, fix.location);
      if (quote) {
        return { ...quote, waitingFeeAmount, estimateSource: driver ? 'driver' as const : 'passenger' as const };
      }
    }

    const amount = Number(booking.paymentAmount ?? this.resolveBookingPaymentAmount(booking, booking.trip));
    if (!Number.isFinite(amount) || amount < 0) {
      throw new BadRequestException('Le tarif de la réservation est indisponible.');
    }
    return {
      bookingId: booking.id,
      isEstimate: true,
      estimateSource: 'range' as const,
      currency: 'CDF' as const,
      originalPassengerAmount: amount,
      prepaidAmount: booking.paymentStatus === BookingPaymentStatus.SUCCEEDED ? amount : 0,
      minimumAmount: Math.min(amount, MINIMUM_INTERRUPTION_FARE_CDF + waitingFeeAmount),
      waitingFeeAmount,
    };
  }

  /** Internal quote plus server-side evidence. Never accept evidence from HTTP. */
  async preparePassengerInterruptionFare(
    bookingId: string,
    passengerId: string,
    coordinates?: RequestTripInterruptionDto['coordinates'],
  ) {
    const booking = await this.readPassengerInterruptionBooking(bookingId, passengerId);
    // Keep legacy coordinate validation, but never use these coordinates to price the ride.
    if (coordinates) this.buildInterruptionPoint(coordinates, booking.trip);
    const evidence = capturePassengerInterruptionEvidence(booking);
    const quote = await this.calculatePassengerInterruptionQuote(booking, evidence.location);
    if (!quote)
      throw new BadRequestException(
        'Le montant ne peut pas encore être calculé. La position ou la distance est indisponible.',
      );
    return { evidence, quote };
  }

  private async calculatePassengerInterruptionQuote(booking: Booking, location: Point) {
    // Same inputs and policy as the actual passenger-requested interruption.
    // In particular, old bookings must not be repriced using a subsequently edited trip.
    const fare = await this.calculateDistanceBasedFareAdjustment(booking, location);
    if (!fare) return null;
    const quote = calculateInterruptionFare(
      fare.originalAmount,
      Number(
        booking.paymentAmount ??
          this.resolveBookingPaymentAmount(booking, booking.trip),
      ),
      fare.plannedDistanceMeters,
      fare.travelledDistanceMeters,
      this.chargedWaitingFee(booking),
    );
    return {
      ...quote,
      bookingId: booking.id,
      isEstimate: true,
      prepaidAmount:
        booking.paymentStatus === BookingPaymentStatus.SUCCEEDED
          ? quote.originalPassengerAmount
          : 0,
    };
  }

  async quoteDriverInterruptionFare(
    booking: Booking,
    location: Point | null,
  ): Promise<Omit<InterruptionFareQuote, 'id' | 'requestId' | 'bookingId'>> {
    if (
      booking.status !== BookingStatus.ACCEPTED ||
      !this.hasBookingBeenPickedUpForRideProgress(booking)
    ) {
      throw new BadRequestException(
        'Cette réservation ne peut plus être interrompue.',
      );
    }
    const origin = booking.passengerOriginPoint ?? booking.trip.departurePoint;
    const destination =
      booking.passengerDestinationPoint ?? booking.trip.arrivalPoint;
    if (!origin || !destination || !location)
      throw new BadRequestException(
        "Le montant ne peut pas encore être calculé : la position d'arrêt est indisponible. Vous pouvez attendre et réessayer.",
      );
    const [planned, travelled] = await Promise.all([
      this.calculateRouteDistanceMeters(
        origin,
        destination,
        `interruption ${booking.id}: planned`,
      ),
      this.calculateRouteDistanceMeters(
        origin,
        location,
        `interruption ${booking.id}: travelled`,
      ),
    ]);
    if (
      planned === null ||
      planned <= 0 ||
      travelled === null ||
      travelled < 0
    ) {
      throw new BadRequestException(
        'La distance est indisponible. Attendez quelques instants puis réessayez.',
      );
    }
    const quote = calculateInterruptionFare(
      this.resolveBookingGrossPaymentAmount(booking, booking.trip),
      Number(
        booking.paymentAmount ??
          this.resolveBookingPaymentAmount(booking, booking.trip),
      ),
      planned,
      travelled,
      this.chargedWaitingFee(booking),
    );
    return {
      ...quote,
      prepaidAmount:
        booking.paymentStatus === BookingPaymentStatus.SUCCEEDED
          ? quote.originalPassengerAmount
          : 0,
    };
  }

  async applyDriverInterruptionFare(
    booking: Booking,
    quote: Omit<InterruptionFareQuote, 'id' | 'requestId'>,
    manager: EntityManager,
  ) {
    if (
      booking.paymentTransactionId &&
      [BookingPaymentStatus.PENDING, BookingPaymentStatus.INITIATED].includes(
        booking.paymentStatus,
      )
    ) {
      throw new BadRequestException(
        'Un paiement est déjà en cours. Attendez sa confirmation avant de terminer cette réservation.',
      );
    }
    // Record what was actually prepaid at acceptance, not a later payment of the reduced fare.
    quote.prepaidAmount =
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED
        ? Number(booking.paymentAmount)
        : 0;
    if (
      Number(booking.paymentAmount) !== quote.originalPassengerAmount ||
      Number(booking.grossPaymentAmount ?? booking.paymentAmount) !==
        quote.originalAmount
    ) {
      throw new BadRequestException(
        'Le montant de la réservation a changé. Contactez notre assistance avant de payer.',
      );
    }
    const now = new Date();
    booking.originalPaymentAmount = quote.originalAmount;
    booking.grossPaymentAmount = quote.finalAmount;
    booking.paymentAmount = quote.passengerAmount;
    booking.paymentCurrency = quote.currency;
    booking.zwangaSubsidyAmount = this.roundMoney(
      quote.finalAmount - quote.passengerAmount,
    );
    booking.passengerPaymentRate =
      quote.finalAmount > 0 ? quote.passengerAmount / quote.finalAmount : null;
    booking.plannedDistanceMeters = quote.plannedDistanceMeters;
    booking.travelledDistanceMeters = quote.travelledDistanceMeters;
    booking.pricePerKilometer = this.roundMoney(
      quote.originalAmount / (quote.plannedDistanceMeters / 1000),
    );
    booking.fareAdjustmentAmount = this.roundMoney(
      quote.originalAmount - quote.finalAmount,
    );
    booking.fareAdjustedAt = now;
    booking.interruptionFareLocked = true;
    booking.droppedOff = true;
    booking.droppedOffAt = now;
    booking.droppedOffConfirmedByPassenger = true;
    booking.droppedOffConfirmedAt = now;
    booking.status = BookingStatus.COMPLETED;
    await manager.save(Booking, booking);
  }

  async settleDriverInterruptionFare(bookingId: string, prepaidAmount: number) {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });
    if (!booking || !booking.interruptionFareLocked)
      throw new BadRequestException(
        "Le montant de l'arrêt n'a pas été confirmé.",
      );
    const refund = this.roundMoney(
      Math.max(0, prepaidAmount - Number(booking.paymentAmount)),
    );
    if (
      refund > 0 &&
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED &&
      [TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS].includes(
        booking.paymentMode,
      )
    ) {
      await this.walletService.creditBookingFareAdjustment(booking, refund);
    }
    const saved = await this.settlePaymentAfterArrival(booking);
    await this.invalidateBookingCaches(saved);
    return saved;
  }


  private async calculateDistanceBasedFareAdjustment(
    booking: Booking,
    interruptionLocation?: Point | null,
  ): Promise<{
    originalAmount: number;
    finalAmount: number;
    passengerAmount: number;
    adjustmentAmount: number;
    plannedDistanceMeters: number;
    travelledDistanceMeters: number;
    pricePerKilometer: number;
  } | null> {
    const storedOriginalAmount = Number(
      booking.originalPaymentAmount ??
        booking.grossPaymentAmount ??
        booking.paymentAmount,
    );
    const originalAmount =
      Number.isFinite(storedOriginalAmount) && storedOriginalAmount >= 0
        ? storedOriginalAmount
        : this.calculateBookingPaymentAmount(
            booking.trip,
            booking.numberOfSeats,
          );

    if (
      booking.fareAdjustedAt &&
      booking.plannedDistanceMeters !== null &&
      booking.plannedDistanceMeters !== undefined &&
      booking.travelledDistanceMeters !== null &&
      booking.travelledDistanceMeters !== undefined &&
      booking.pricePerKilometer !== null &&
      booking.pricePerKilometer !== undefined &&
      booking.fareAdjustmentAmount !== null &&
      booking.fareAdjustmentAmount !== undefined
    ) {
      return {
        originalAmount,
        finalAmount: Number(
          booking.grossPaymentAmount ?? booking.paymentAmount ?? originalAmount,
        ),
        passengerAmount: Number(booking.paymentAmount ?? originalAmount),
        adjustmentAmount: Number(booking.fareAdjustmentAmount),
        plannedDistanceMeters: booking.plannedDistanceMeters,
        travelledDistanceMeters: booking.travelledDistanceMeters,
        pricePerKilometer: Number(booking.pricePerKilometer),
      };
    }

    const origin =
      booking.passengerOriginPoint ?? booking.trip.departurePoint ?? null;
    const destination =
      booking.passengerDestinationPoint ?? booking.trip.arrivalPoint ?? null;

    if (
      originalAmount < 0 ||
      (originalAmount === 0 &&
        (booking.paymentAmount == null || Number(booking.paymentAmount) !== 0)) ||
      !origin ||
      !destination ||
      !interruptionLocation
    ) {
      return null;
    }

    const [plannedDistanceMeters, rawTravelledDistanceMeters] =
      await Promise.all([
        this.calculateRouteDistanceMeters(
          origin,
          destination,
          `booking ${booking.id} planned route`,
        ),
        this.calculateRouteDistanceMeters(
          origin,
          interruptionLocation,
          `booking ${booking.id} travelled route`,
        ),
      ]);

    if (
      plannedDistanceMeters === null ||
      plannedDistanceMeters <= 0 ||
      rawTravelledDistanceMeters === null ||
      rawTravelledDistanceMeters < 0
    ) {
      return null;
    }

    const travelledDistanceMeters = Math.min(
      plannedDistanceMeters,
      Math.max(0, rawTravelledDistanceMeters),
    );
    const waitingFee = this.chargedWaitingFee(booking);
    const pricePerKilometer = this.roundMoney(
      (originalAmount - waitingFee) / (plannedDistanceMeters / 1000),
    );
    const { finalAmount, passengerAmount } = calculateInterruptionFare(
      originalAmount,
      Number(
        booking.paymentAmount ??
          this.resolveBookingPaymentAmount(booking, booking.trip),
      ),
      plannedDistanceMeters,
      travelledDistanceMeters,
      waitingFee,
    );

    return {
      originalAmount,
      finalAmount,
      passengerAmount,
      adjustmentAmount: this.roundMoney(originalAmount - finalAmount),
      plannedDistanceMeters,
      travelledDistanceMeters,
      pricePerKilometer,
    };
  }

  /** Waiting fees already included in the booking price: a fixed part, never prorated by distance. */
  private chargedWaitingFee(booking: Booking): number {
    const fee = Number(booking.waitingFeeAmount ?? 0);
    const passengerAmount = Number(booking.paymentAmount ?? 0);
    return Number.isFinite(fee) && fee > 0 && fee <= passengerAmount ? fee : 0;
  }

  private async calculateRouteDistanceMeters(
    originPoint: Point,
    destinationPoint: Point,
    context: string,
  ): Promise<number | null> {
    const origin = this.pointToLatLng(originPoint);
    const destination = this.pointToLatLng(destinationPoint);
    if (!origin || !destination) {
      return null;
    }

    try {
      const directions = await this.googleMapsService.getDirections({
        origin: { lat: origin.latitude, lng: origin.longitude },
        destination: {
          lat: destination.latitude,
          lng: destination.longitude,
        },
        mode: TravelMode.DRIVING,
        region: 'CD',
      });
      const legs = directions.routes?.[0]?.legs ?? [];
      const distanceMeters = legs.reduce(
        (sum, leg) => sum + (Number(leg.distance) || 0),
        0,
      );

      if (legs.length > 0 && distanceMeters >= 0) {
        return Math.round(distanceMeters);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Unable to calculate route distance for ${context}: ${message}`,
      );
    }

    const straightLineDistance = this.calculatePointDistanceMeters(
      originPoint,
      destinationPoint,
    );
    return straightLineDistance === null
      ? null
      : Math.round(straightLineDistance);
  }

  private roundMoney(value: number): number {
    return Math.round(Number(value) * 100) / 100;
  }

  private buildInterruptionPoint(
    coordinates: RequestTripInterruptionDto['coordinates'],
    trip: Trip,
  ): Point | null {
    if (!coordinates) {
      return null;
    }

    const coordinate = normalizeCoordinateForTrip(
      coordinates.latitude,
      coordinates.longitude,
      trip,
    );

    if (!coordinate) {
      throw new BadRequestException(
        "Position d'interruption invalide ou incohérente avec le trajet",
      );
    }

    return buildPointFromCoordinate(coordinate);
  }

  async initiateBookingPayment(
    bookingId: string,
    passengerId: string,
    dto: InitiatePaymentDto,
  ): Promise<BookingPaymentResponse> {
    return this.bookingPayments.initiateBookingPayment(
      bookingId, passengerId, dto, this.bookingPaymentEffects(),
    );
  }

  async handleFlexPayCallback(
    dto: FlexPayCallbackDto,
  ): Promise<BookingFlexPayCallbackResponse> {
    return this.bookingPayments.handleFlexPayCallback(
      dto, this.bookingPaymentEffects(),
    );
  }

  async checkBookingPaymentStatus(
    passengerId: string,
    orderNumber: string,
  ): Promise<BookingPaymentResponse> {
    return this.bookingPayments.checkBookingPaymentStatus(
      passengerId, orderNumber, this.bookingPaymentEffects(),
    );
  }

  async updateStatus(
    bookingId: string,
    driverId: string,
    updateStatusDto: UpdateBookingStatusDto,
  ): Promise<Booking> {
    this.logger.log(
      `Updating booking ${bookingId} status to ${updateStatusDto.status} by driver ${driverId}`,
    );

    return this.updateStatusTransactionally(
      bookingId,
      driverId,
      updateStatusDto,
    );
  }

  /** Internal only: request, booking and trip locks are held by the caller.
   * Never sends money or performs external I/O inside the reassignment transaction. */
  async cancelUnpaidBookingForDriverChange(
    manager: EntityManager,
    booking: Booking,
    trip: Trip,
  ): Promise<void> {
    if (
      ![BookingStatus.PENDING, BookingStatus.ACCEPTED].includes(
        booking.status,
      ) ||
      booking.pickedUp ||
      booking.pickedUpAt ||
      booking.pickedUpConfirmedByPassenger ||
      booking.pickedUpConfirmedAt ||
      booking.droppedOff ||
      booking.droppedOffAt ||
      Object.keys(booking.rideDeclarations ?? {}).length ||
      booking.rideEffectsPending?.length
    ) {
      throw new ConflictException({
        code: 'REQUEST_DRIVER_CHANGE_PICKUP_STARTED',
        message:
          'Impossible de changer de conducteur : une prise en charge est déjà déclarée. Contactez l’assistance en cas de problème.',
      });
    }
    // Include historical/failed attempts: a late provider success is still possible.
    // An unpaid booking's PENDING status alone is not a payment attempt.
    if (
      booking.paidAt ||
      booking.cashReceivedAt ||
      Number(booking.cashReceivedAmount) > 0 ||
      booking.mixedPaymentAt ||
      Number(booking.mixedTokenQuantity) > 0 ||
      Number(booking.mixedTokenAmount) > 0 ||
      booking.paymentTransactionId ||
      booking.paymentReference ||
      [BookingPaymentStatus.INITIATED, BookingPaymentStatus.SUCCEEDED].includes(
        booking.paymentStatus,
      ) ||
      (await manager.exists(PaymentTransaction, {
        where: { relatedEntityType: 'booking', relatedEntityId: booking.id },
      })) ||
      (await manager.exists(WalletLedgerEntry, {
        where: { relatedEntityType: 'booking', relatedEntityId: booking.id },
      }))
    ) {
      throw new ConflictException({
        code: 'REQUEST_DRIVER_CHANGE_PAYMENT_ENGAGED',
        message:
          'Un paiement a déjà été engagé pour cette réservation. Contactez l’assistance avant de changer de conducteur.',
      });
    }
    this.releaseFirstTripSubsidyReservation(booking, trip);
    await manager.update(Booking, booking.id, {
      id: booking.id,
      status: BookingStatus.CANCELLED,
      cancelledAt: new Date(),
      grossPaymentAmount: booking.grossPaymentAmount,
      paymentAmount: booking.paymentAmount,
      firstTripSubsidyApplied: booking.firstTripSubsidyApplied,
      passengerPaymentRate: booking.passengerPaymentRate,
      zwangaSubsidyAmount: booking.zwangaSubsidyAmount,
    });
    await this.recalculateAvailableSeatsForTrip(trip.id, manager);
  }

  async cancel(bookingId: string, userId: string): Promise<void> {
    this.logger.log(`Cancelling booking ${bookingId} by user ${userId}`);
    const { booking, oldStatus } = await this.cancellations.execute(
      bookingId,
      userId,
    );
    await this.finishBookingCancellation(booking, oldStatus, userId, false);
  }

  async cancelAsAdmin(bookingId: string, adminId: string): Promise<void> {
    const { booking, oldStatus } = await this.cancellations.executeAsAdmin(bookingId, adminId);
    await this.finishBookingCancellation(booking, oldStatus, adminId, true);
  }

  private async finishBookingCancellation(
    booking: Booking, oldStatus: BookingStatus, actorId: string, byAdmin: boolean,
  ): Promise<void> {
    const bookingId = booking.id;
    const trip = booking.trip;
    const isPassenger = !byAdmin && booking.passengerId === actorId;
    const isDriver = !byAdmin && trip.driverId === actorId;
    await this.refundPointsPaymentIfNeeded(booking);

    // Remettre les places disponibles si la réservation était en PENDING ou ACCEPTED
    if (oldStatus === BookingStatus.ACCEPTED) {
      const newAvailableSeats = await this.recalculateAvailableSeatsForTrip(
        trip.id,
      );
      this.logger.log(
        `Restored ${booking.numberOfSeats} seats for trip ${trip.id} (booking ${bookingId} cancelled by ${byAdmin ? 'admin' : isDriver ? 'driver' : 'passenger'}). New available seats: ${newAvailableSeats} (totalSeats: ${trip.totalSeats})`,
      );
    }

    // Si c'est un trajet privé, l'annuler tant que le passager n'a pas été
    // pris en charge. Un simple démarrage/arrêt du conducteur ne doit pas
    // transformer l'annulation du passager en trajet terminé.
    // A private request trip may now carry more than one consenting passenger.
    // Cancelling one booking must never terminate the ride of the others.
    if ((isPassenger || byAdmin) && trip.isPrivate) {
      const ended = await finishEmptyPrivateTrip(
        this.tripRepository,
        trip.id,
        booking,
      );
      if (ended && !byAdmin)
        await this.notifyDriverAboutPrivateTripCancellation(
          { ...trip, ...ended },
          booking,
        );
    }

    if (isDriver) {
      await this.notifyPassengerOfStatusChange(
        booking,
        BookingStatus.CANCELLED,
      );
    }

    // Invalidate cache
    await this.cacheService.del(CacheService.getBookingKey(bookingId));
    await this.cacheService.del(
      CacheService.getBookingsByPassengerKey(booking.passengerId),
    );
    await this.cacheService.del(
      CacheService.getBookingsByTripKey(booking.tripId),
    );
    await this.cacheService.del(CacheService.getTripKey(booking.tripId));

    this.logger.log(`Booking ${bookingId} cancelled successfully!`);
  }

  /**
   * Notifie le conducteur qu'un trajet privé a été terminé à cause de l'annulation du passager
   */
  private async notifyDriverAboutPrivateTripCancellation(
    trip: Trip,
    cancelledBooking: Booking,
  ): Promise<void> {
    try {
      if (!trip.driver?.fcmToken) {
        this.logger.debug(
          `Driver ${trip.driverId} has no FCM token, skipping notification`,
        );
        return;
      }

      const passengerName = cancelledBooking.passenger
        ? `${cancelledBooking.passenger.firstName} ${cancelledBooking.passenger.lastName}`
        : 'Le passager';

      const wasCancelledBeforeStart = trip.status === TripStatus.CANCELLED;
      const title = wasCancelledBeforeStart
        ? '🚫 Trajet annulé'
        : '🚫 Trajet terminé';
      const body = `${passengerName} a annulé sa réservation. Le trajet privé de ${trip.departureLocation} à ${trip.arrivalLocation} a été automatiquement ${wasCancelledBeforeStart ? 'annulé' : 'terminé'}.`;

      const data = {
        type: 'private_trip_cancelled',
        tripId: trip.id,
        bookingId: cancelledBooking.id,
        passengerId: cancelledBooking.passengerId,
        departureLocation: trip.departureLocation,
        arrivalLocation: trip.arrivalLocation,
      };

      await this.notificationService.sendNotification(
        trip.driver.fcmToken,
        title,
        body,
        data,
        trip.driverId,
      );
      this.logger.log(
        `Notified driver ${trip.driverId} about private trip ${trip.id} cancellation`,
      );
    } catch (error) {
      this.logger.error(
        `Error notifying driver about private trip cancellation ${trip.id}: ${error.message}`,
        error.stack,
      );
    }
  }

  async acceptBooking(
    bookingId: string,
    driverId: string,
    acceptedPricePerSeat?: number,
  ): Promise<Booking> {
    const booking = await this.updateStatus(bookingId, driverId, {
      status: BookingStatus.ACCEPTED,
      acceptedPricePerSeat,
    });
    return booking;
  }

  async respondToInvitation(
    bookingId: string,
    driverId: string,
    accept: boolean,
  ): Promise<Booking> {
    return this.updateStatusTransactionally(
      bookingId,
      driverId,
      {
        status: accept ? BookingStatus.ACCEPTED : BookingStatus.REJECTED,
        ...(accept
          ? {}
          : { rejectionReason: 'Réservation refusée par le conducteur.' }),
      },
      true,
    );
  }

  async updatePaymentMode(
    bookingId: string,
    passengerId: string,
    paymentMode: TripPaymentMode,
  ): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (
      [
        BookingStatus.CANCELLED,
        BookingStatus.REJECTED,
        BookingStatus.NO_SHOW,
        BookingStatus.BOARDING_UNCERTAIN,
        BookingStatus.EXPIRED,
      ].includes(booking.status)
    ) {
      throw new BadRequestException(
        'Le mode de paiement ne peut plus être modifié',
      );
    }

    if (booking.tokenCashFallbackAt) {
      if (paymentMode === TripPaymentMode.CASH) return booking;
      throw new ConflictException(
        'Le paiement en espèces a été choisi pour ce trajet. Les jetons restent dans votre portefeuille.',
      );
    }
    if (
      booking.mixedPaymentAt ||
      booking.cashReceivedAt ||
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED
    ) {
      throw new BadRequestException(
        'Impossible de changer un paiement déjà confirmé',
      );
    }

    if (
      booking.paymentMode === TripPaymentMode.ELECTRONIC &&
      paymentMode !== TripPaymentMode.ELECTRONIC
    ) {
      let attempt = await this.findCurrentPaymentForBooking(
        booking,
        passengerId,
      );
      if (
        attempt &&
        [PaymentStatus.PENDING, PaymentStatus.INITIATED].includes(
          attempt.status,
        ) &&
        attempt.orderNumber
      ) {
        try {
          attempt = await this.paymentsService.checkPaymentStatus(
            attempt.orderNumber,
            passengerId,
          );
        } catch {
          throw new ConflictException(
            'Votre opérateur n’a pas encore confirmé le résultat. Vérifiez le paiement avant de choisir les espèces.',
          );
        }
      }
      if (attempt?.status === PaymentStatus.SUCCEEDED) {
        await this.applyPaymentToBooking(booking, attempt);
        throw new ConflictException(
          'Ce trajet est déjà payé. Actualisez votre paiement : ne payez pas en espèces.',
        );
      }
      if (
        attempt &&
        ![PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(
          attempt.status,
        )
      ) {
        throw new ConflictException(
          'Paiement encore en cours. Attendez sa confirmation avant de changer de moyen de paiement.',
        );
      }
    }

    if (booking.paymentMode === paymentMode) {
      if (
        (booking.status === BookingStatus.COMPLETED ||
          canPayNearArrival(booking)) &&
        paymentMode === TripPaymentMode.POINTS
      ) {
        const paidBooking = await this.capturePointsPaymentForBooking(
          booking,
          booking.trip,
          false,
          passengerId,
        );
        if (paidBooking.status === BookingStatus.COMPLETED) {
          await this.finalizeCompletedBooking(paidBooking);
        }
        await this.invalidateBookingCaches(paidBooking);
        return paidBooking;
      }
      return booking;
    }

    booking.paymentMode = paymentMode;
    booking.paymentCurrency = this.getTripPaymentCurrency();
    booking.paymentReference = null;
    booking.paymentTransactionId = null;
    await this.applyFirstTripSubsidyPolicy(booking, booking.trip);
    const amount = Number(booking.paymentAmount ?? 0);

    if (amount <= 0) {
      booking.paymentStatus = BookingPaymentStatus.NOT_REQUIRED;
      booking.paidAt = booking.paidAt ?? new Date();
    } else if (
      paymentMode === TripPaymentMode.POINTS ||
      paymentMode === TripPaymentMode.ELECTRONIC
    ) {
      booking.paymentStatus = BookingPaymentStatus.PENDING;
      booking.paidAt = null;
    } else {
      booking.paymentStatus = BookingPaymentStatus.NOT_REQUIRED;
      booking.paidAt = null;
    }

    let savedBooking = await this.saveBookingWithFirstTripSubsidyRaceFallback(
      booking,
      booking.trip,
    );
    if (
      (savedBooking.status === BookingStatus.COMPLETED ||
        canPayNearArrival(savedBooking)) &&
      savedBooking.paymentMode === TripPaymentMode.POINTS
    ) {
      savedBooking = await this.capturePointsPaymentForBooking(
        savedBooking,
        savedBooking.trip,
        false,
        passengerId,
      );
    }
    await this.invalidateBookingCaches(savedBooking);
    if (
      savedBooking.status === BookingStatus.COMPLETED &&
      savedBooking.paymentStatus === BookingPaymentStatus.SUCCEEDED
    ) {
      await this.finalizeCompletedBooking(savedBooking);
    }
    return savedBooking;
  }

  async rejectBooking(
    bookingId: string,
    driverId: string,
    reason: string,
  ): Promise<Booking> {
    const booking = await this.updateStatus(bookingId, driverId, {
      status: BookingStatus.REJECTED,
      rejectionReason: reason,
    });
    return booking;
  }

  async getDriverContact(bookingId: string, requesterId: string) {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    if (
      booking.passengerId !== requesterId &&
      booking.trip.driverId !== requesterId
    ) {
      throw new ForbiddenException('Accès refusé');
    }

    if (
      requesterId !== booking.trip.driverId &&
      !canContactBookingDriver(booking.status, booking.trip.status)
    ) {
      throw new ForbiddenException(
        'Le contact du conducteur n’est plus disponible pour cette réservation',
      );
    }
    const driver = booking.trip.driver;

    if (!driver) {
      throw new NotFoundException('Conducteur non trouvé');
    }

    // Convert S3 key to presigned URL
    const profilePicture = driver.profilePicture
      ? await this.fileUploadService.getPresignedUrlIfS3Key(
          driver.profilePicture,
        )
      : null;

    return {
      driver: {
        id: driver.id,
        firstName: driver.firstName,
        lastName: driver.lastName,
        phone: driver.phone,
        profilePicture: profilePicture || driver.profilePicture,
      },
    };
  }

  private ensurePassengerOwnsBooking(
    booking: Booking,
    passengerId: string,
  ): void {
    if (booking.passengerId !== passengerId) {
      throw new ForbiddenException('Acces refuse');
    }
  }

  private ensureBookingCanBePaid(booking: Booking): void {
    ensureBookingCanBePaid(booking);
  }


  private async capturePointsPaymentForBooking(
    booking: Booking,
    _trip: Trip,
    recoveryOnly = false,
    payingPassengerId?: string,
  ): Promise<Booking> {
    if (booking.paymentMode !== TripPaymentMode.POINTS) {
      if (recoveryOnly)
        throw new ConflictException(
          'Le mode de paiement a changé pendant la régularisation',
        );
      return booking;
    }

    if (
      booking.status !== BookingStatus.COMPLETED &&
      !this.hasBookingBeenDroppedOffForTripEnd(booking) &&
      !canPayNearArrival(booking)
    ) {
      throw new BadRequestException(
        `Le paiement en jetons est disponible à ${EARLY_PAYMENT_DISTANCE_METERS} mètres ou moins de votre destination ou après l’arrivée.`,
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const lockedBooking = await manager.findOne(Booking, {
        where: { id: booking.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedBooking) {
        throw new NotFoundException('Réservation non trouvée');
      }

      const lockedTrip = await manager.findOne(Trip, {
        where: { id: lockedBooking.tripId },
      });
      if (!lockedTrip) {
        throw new NotFoundException('Trajet non trouvé');
      }
      lockedBooking.trip = lockedTrip;

      if (recoveryOnly) {
        // Recovery never reprices a historical fare or creates a new wallet debit.
        // Recheck the proof and lifecycle under the booking lock, not just the cron snapshot.
        if (
          lockedBooking.status !== BookingStatus.COMPLETED ||
          lockedBooking.paymentMode !== TripPaymentMode.POINTS ||
          lockedBooking.tokenCashFallbackAt ||
          !Number.isFinite(Number(lockedBooking.paymentAmount)) ||
          !(Number(lockedBooking.paymentAmount) > 0)
        ) {
          throw new ConflictException(
            'Règlement en jetons à vérifier manuellement',
          );
        }
        const entries = await manager.find(WalletLedgerEntry, {
          where: {
            userId: lockedBooking.passengerId,
            relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
            relatedEntityId: lockedBooking.id,
            type: In([
              WalletLedgerEntryType.BOOKING_PAYMENT,
              WalletLedgerEntryType.BOOKING_REFUND,
            ]),
          },
        });
        const debits = entries.filter(
          (entry) =>
            entry.type === WalletLedgerEntryType.BOOKING_PAYMENT &&
            Number.isFinite(Number(entry.amount)) &&
            Number(entry.amount) < 0 &&
            ['PTS', 'POINTS'].includes(entry.currency),
        );
        if (
          debits.length !== 1 ||
          entries.some(
            (entry) => entry.type === WalletLedgerEntryType.BOOKING_REFUND,
          )
        ) {
          throw new ConflictException(
            'Débit en jetons absent, ambigu ou remboursé',
          );
        }
        const quotedValue = Number(lockedBooking.cashCommissionTokenValue);
        if (
          !Number.isFinite(quotedValue) ||
          quotedValue <= 0 ||
          this.roundMoney(-Number(debits[0].amount)) <
            this.roundMoney(Number(lockedBooking.paymentAmount) / quotedValue)
        ) {
          throw new ConflictException(
            'Le débit ne couvre pas le montant historique du trajet',
          );
        }
        lockedBooking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
        lockedBooking.paidAt = lockedBooking.paidAt ?? debits[0].createdAt;
        const settled = await manager.save(lockedBooking);
        settled.trip = lockedTrip;
        const earning =
          await this.driverSettlementsService.recordCompletedBookingEarningWithManager(
            manager,
            settled,
          );
        if (!earning)
          throw new ConflictException(
            'Le gain conducteur n’a pas pu être régularisé',
          );
        return settled;
      }

      if (lockedBooking.tokenCashFallbackAt) return lockedBooking;
      if (lockedBooking.paymentMode !== TripPaymentMode.POINTS) {
        throw new BadRequestException(
          'Le mode de paiement de la réservation a changé',
        );
      }
      if (lockedBooking.paymentStatus === BookingPaymentStatus.SUCCEEDED)
        return lockedBooking;
      if (
        lockedBooking.status !== BookingStatus.COMPLETED &&
        !this.hasBookingBeenDroppedOffForTripEnd(lockedBooking) &&
        !canPayNearArrival(lockedBooking)
      ) {
        throw new BadRequestException(
          `Votre position doit être confirmée à ${EARLY_PAYMENT_DISTANCE_METERS} mètres ou moins de votre destination pour payer avant l’arrivée.`,
        );
      }

      lockedBooking.paymentCurrency = this.getTripPaymentCurrency();
      await this.applyFirstTripSubsidyPolicy(
        lockedBooking,
        lockedTrip,
        manager,
      );
      const savedFareBooking =
        await this.saveBookingWithFirstTripSubsidyRaceFallback(
          lockedBooking,
          lockedTrip,
          manager,
        );
      savedFareBooking.trip = lockedTrip;
      const amount = Number(savedFareBooking.paymentAmount ?? 0);

      if (amount <= 0) {
        savedFareBooking.paymentStatus = BookingPaymentStatus.NOT_REQUIRED;
        savedFareBooking.paidAt = savedFareBooking.paidAt ?? new Date();
        return manager.save(savedFareBooking);
      }

      const receipt = await manager.findOne(Booking, {
        where: { id: lockedBooking.id },
        select: { id: true, rideDeclarations: true },
      });
      if (!hasArrivalPaymentEvidence(
        savedFareBooking, receipt?.rideDeclarations ?? {}, payingPassengerId,
      )) {
        throw new ConflictException({
          code: 'PASSENGER_PAYMENT_CONFIRMATION_REQUIRED',
          message: 'Confirmez le paiement depuis votre réservation. La déclaration du conducteur seule ne permet pas de débiter vos jetons.',
        });
      }

      await this.walletService.payForBookingWithManager(
        manager,
        savedFareBooking,
        amount,
      );
      savedFareBooking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
      savedFareBooking.paidAt = savedFareBooking.paidAt ?? new Date();
      const savedBooking = await manager.save(savedFareBooking);
      savedBooking.trip = lockedTrip;

      // Paying early does not complete a ride or release its driver earnings early.
      if (savedBooking.status === BookingStatus.COMPLETED) {
        await this.driverSettlementsService.recordCompletedBookingEarningWithManager(
          manager,
          savedBooking,
        );
      }

      this.logger.log(
        `TOKEN_TRIP_SETTLEMENT_COMMITTED bookingId=${savedBooking.id} amount=${amount} currency=${savedBooking.paymentCurrency}`,
      );
      return savedBooking;
    });
  }

  private async settlePaymentAfterArrival(booking: Booking, payingPassengerId?: string): Promise<Booking> {
    let completedBooking = booking;
    // Transport earns the base token independently of payment/driver settlement.
    await this.walletService.awardBaseLoyaltyForBooking(completedBooking);
    const trip =
      completedBooking.trip ??
      (await this.tripRepository.findOne({
        where: { id: completedBooking.tripId },
      }));

    if (!trip) {
      return completedBooking;
    }

    if (
      completedBooking.paymentMode === TripPaymentMode.POINTS &&
      completedBooking.paymentStatus !== BookingPaymentStatus.SUCCEEDED
    ) {
      try {
        completedBooking = await this.capturePointsPaymentForBooking(
          completedBooking,
          trip,
          false,
          payingPassengerId,
        );
      } catch (error) {
        // A concurrent explicit passenger payment may have won. Never overwrite
        // it with this evaluator's stale PENDING snapshot after a rejected debit.
        const latest = await this.bookingRepository.findOne({
          where: { id: completedBooking.id }, relations: ['trip'],
        });
        if (!latest) throw new NotFoundException('Réservation non trouvée');
        completedBooking = latest;
        this.logger.warn(
          `Paiement en jetons differe apres arrivee pour la reservation ${completedBooking.id}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    } else if (completedBooking.paymentMode !== TripPaymentMode.POINTS) {
      completedBooking.paymentCurrency = this.getTripPaymentCurrency();
      await this.applyFirstTripSubsidyPolicy(completedBooking, trip);
      completedBooking = await this.saveBookingWithFirstTripSubsidyRaceFallback(completedBooking, trip);
      completedBooking.trip = trip;
      if (Number(completedBooking.paymentAmount ?? 0) <= 0 || completedBooking.paymentMode === TripPaymentMode.CASH) {
        completedBooking.paymentStatus = BookingPaymentStatus.NOT_REQUIRED;
        completedBooking.paidAt = null;
        completedBooking = await this.bookingRepository.save(completedBooking);
      }
    }

    await this.finalizeCompletedBooking(completedBooking);

    return completedBooking;
  }

  private async refundPointsPaymentIfNeeded(
    booking: Booking,
    nextPaymentStatus = BookingPaymentStatus.CANCELLED,
  ): Promise<void> {
    if (
      booking.paymentMode !== TripPaymentMode.POINTS ||
      booking.paymentStatus !== BookingPaymentStatus.SUCCEEDED
    ) {
      return;
    }

    const refunded = await this.walletService.refundBookingPayment(booking);
    if (!refunded) {
      return;
    }

    booking.paymentStatus = nextPaymentStatus;
    booking.paidAt = null;
    await this.bookingRepository.save(booking);
  }

  private async finalizeCompletedBooking(booking: Booking): Promise<void> {
    const completedBooking =
      booking.trip && booking.trip.driverId
        ? booking
        : await this.bookingRepository.findOne({
            where: { id: booking.id },
            relations: ['trip', 'passenger'],
          });

    if (!completedBooking?.trip) {
      return;
    }

    await this.walletService.awardBaseLoyaltyForBooking(completedBooking);

    const grossAmount = this.resolveBookingGrossPaymentAmount(
      completedBooking,
      completedBooking.trip,
    );
    const passengerAmount = Number(completedBooking.paymentAmount ?? 0);

    if (
      grossAmount > 0 &&
      completedBooking.paymentMode !== TripPaymentMode.CASH &&
      completedBooking.paymentStatus !== BookingPaymentStatus.SUCCEEDED
    ) {
      this.logger.debug(
        `Financial finalization deferred for unpaid booking ${completedBooking.id}`,
      );
      return;
    }

    if (grossAmount > 0 && !completedBooking.grossPaymentAmount) {
      completedBooking.grossPaymentAmount = grossAmount;
    }

    if (grossAmount > 0 && !completedBooking.paymentAmount) {
      await this.applyFirstTripSubsidyPolicy(
        completedBooking,
        completedBooking.trip,
      );
      completedBooking.paymentCurrency = this.getTripPaymentCurrency();
      await this.saveBookingWithFirstTripSubsidyRaceFallback(
        completedBooking,
        completedBooking.trip,
      );
    }

    await this.driverSettlementsService.recordCompletedBookingEarning(
      completedBooking,
    );
    await this.ensureLoyaltyDistanceForCompletedBooking(completedBooking);
    await this.walletService.awardLoyaltyForBooking(
      completedBooking,
      Number.isFinite(passengerAmount) && passengerAmount > 0
        ? passengerAmount
        : Number(completedBooking.paymentAmount ?? grossAmount),
    );
    await this.referralsService.awardBookingReward(completedBooking);
    if (completedBooking.trip.tripRequestId)
      await this.completePaidRequestTrip(completedBooking.tripId);
  }

  /** Also called after cash receipts. Payment and arrival may arrive in either order. */
  async completePaidRequestTrip(tripId: string): Promise<boolean> {
    const completed = await completePaidRequestTransaction(
      this.tripRepository,
      tripId,
      new Date(),
    );
    if (!completed) return false;
    await this.cacheService.del(CacheService.getTripKey(tripId));
    await this.cacheService.del(CacheService.getTripsListKey());
    await this.cacheService.del(CacheService.getTripsListKey('all'));
    await this.walletService.awardLoyaltyForCompletedTrip(completed);
    await this.driverSettlementsService.notifyDriverTripRevenue(
      completed.driverId,
      tripId,
    );
    return true;
  }

  private async ensureLoyaltyDistanceForCompletedBooking(
    booking: Booking,
  ): Promise<void> {
    const existingDistance = Number(
      booking.travelledDistanceMeters ?? booking.plannedDistanceMeters ?? 0,
    );
    if (Number.isFinite(existingDistance) && existingDistance > 0) {
      return;
    }

    const origin =
      booking.passengerOriginPoint ?? booking.trip.departurePoint ?? null;
    const destination =
      booking.passengerDestinationPoint ?? booking.trip.arrivalPoint ?? null;
    if (!origin || !destination) {
      return;
    }

    const distanceMeters = await this.calculateRouteDistanceMeters(
      origin,
      destination,
      `booking ${booking.id} loyalty distance`,
    );
    if (!distanceMeters || distanceMeters <= 0) {
      return;
    }

    booking.plannedDistanceMeters =
      booking.plannedDistanceMeters ?? distanceMeters;
    booking.travelledDistanceMeters =
      booking.travelledDistanceMeters ?? distanceMeters;
    await this.bookingRepository.save(booking);
  }

  private calculateBookingPaymentAmount(
    trip: Trip,
    numberOfSeats: number,
  ): number {
    return calculateBookingPaymentAmount(trip, numberOfSeats);
  }

  private resolveBookingPaymentAmount(booking: Booking, trip: Trip): number {
    if (booking.mixedPaymentAt) return Number(booking.paymentAmount);
    if (booking.interruptionFareLocked)
      return this.roundMoney(Number(booking.paymentAmount));
    // The agreed amount is authoritative, not the rounded display ratio.
    if (
      this.isFirstTripSubsidyReserved(booking) &&
      booking.paymentAmount != null &&
      Number.isFinite(Number(booking.paymentAmount))
    ) {
      return this.roundMoney(Number(booking.paymentAmount));
    }
    const grossAmount = this.resolveBookingGrossPaymentAmount(booking, trip);
    if (
      this.isFirstTripSubsidyReserved(booking) &&
      booking.passengerPaymentRate !== null &&
      booking.passengerPaymentRate !== undefined
    ) {
      const rate = Number(booking.passengerPaymentRate);
      if (Number.isFinite(rate) && rate > 0 && rate < 1) {
        return this.roundMoney(grossAmount * rate);
      }
    }

    return grossAmount;
  }

  private resolveBookingGrossPaymentAmount(
    booking: Booking,
    trip: Trip,
  ): number {
    return resolveBookingGrossPaymentAmount(booking, trip);
  }

  private async applyFirstTripSubsidyPolicy(
    booking: Booking,
    trip: Trip,
    manager?: EntityManager,
  ): Promise<BookingFareBreakdown> {
    return applyBookingSubsidy(booking, trip, {
      canReserve: (current, grossAmount) =>
        this.canReserveFirstTripSubsidy(current, grossAmount, manager),
      passengerRate: () => this.getFirstTripPassengerPaymentRate(),
    });
  }

  private async canReserveFirstTripSubsidy(
    booking: Booking,
    grossAmount: number,
    manager?: EntityManager,
  ): Promise<boolean> {
    return canReserveBookingSubsidy(booking, grossAmount, {
      enabled: () => this.isFirstTripSubsidyEnabled(),
      currency: () => this.getTripPaymentCurrency(),
      hasCompletedRide: () =>
        this.hasPassengerCompletedRideBefore(booking, manager),
      hasOtherSubsidyReservation: async () => {
        const where: FindOptionsWhere<Booking> = {
          passengerId: booking.passengerId,
          firstTripSubsidyApplied: true,
          status: Not(In(this.FIRST_TRIP_SUBSIDY_RELEASED_STATUSES)),
        };

        if (booking.id) {
          where.id = Not(booking.id);
        }

        const existingReservationCount = manager
          ? await manager.count(Booking, { where })
          : await this.bookingRepository.count({ where });

        return existingReservationCount > 0;
      },
    });
  }

  private async hasPassengerCompletedRideBefore(
    booking: Booking,
    manager?: EntityManager,
  ): Promise<boolean> {
    if (!booking.passengerId) {
      return false;
    }

    const baseWhere: FindOptionsWhere<Booking> = {
      passengerId: booking.passengerId,
    };
    if (booking.id) {
      baseWhere.id = Not(booking.id);
    }

    const where: FindOptionsWhere<Booking>[] = [
      { ...baseWhere, status: BookingStatus.COMPLETED },
      { ...baseWhere, droppedOff: true },
      { ...baseWhere, droppedOffConfirmedByPassenger: true },
      { ...baseWhere, paymentStatus: BookingPaymentStatus.SUCCEEDED },
    ];

    const completedRideCount = manager
      ? await manager.count(Booking, { where })
      : await this.bookingRepository.count({ where });

    return completedRideCount > 0;
  }

  private isFirstTripSubsidyEnabled(): boolean {
    return subsidyEnabled(
      this.configService.get('FIRST_TRIP_SUBSIDY_ENABLED'),
      (message) => this.logger.warn(message),
    );
  }

  private getFirstTripPassengerPaymentRate(): number {
    return subsidyPassengerRate(
      this.configService.get('FIRST_TRIP_PASSENGER_PAYMENT_RATE'),
      (message) => this.logger.warn(message),
    );
  }

  private isFirstTripSubsidyReserved(booking: Booking): boolean {
    return isBookingSubsidyReserved(booking);
  }

  private resetFirstTripSubsidyReservation(
    booking: Booking,
    trip?: Trip,
    grossAmountOverride?: number,
  ): void {
    resetFirstTripSubsidyReservation(booking, trip, grossAmountOverride);
  }

  private releaseFirstTripSubsidyReservation(
    booking: Booking,
    trip?: Trip,
  ): void {
    releaseFirstTripSubsidyReservation(booking, trip);
  }

  private async saveBookingWithFirstTripSubsidyRaceFallback(
    booking: Booking,
    trip: Trip,
    manager?: EntityManager,
  ): Promise<Booking> {
    try {
      return await (manager
        ? booking.firstTripSubsidyApplied
          ? // A uniqueness error aborts a PostgreSQL transaction. Isolate the
            // discounted attempt in a savepoint before retrying the normal fare.
            manager.transaction((inner) => inner.save(booking))
          : manager.save(booking)
        : this.bookingRepository.save(booking));
    } catch (error) {
      if (
        !booking.firstTripSubsidyApplied ||
        !this.isUniqueConstraintViolation(error)
      ) {
        throw error;
      }

      this.logger.warn(
        `First-trip subsidy race detected for passenger ${booking.passengerId}; booking ${booking.id} will use the full fare`,
      );
      this.resetFirstTripSubsidyReservation(booking, trip);
      return await (manager
        ? manager.save(booking)
        : this.bookingRepository.save(booking));
    }
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505',
    );
  }

  private getTripPaymentCurrency(): string {
    return tripPaymentCurrency(this.configService.get('TRIP_PAYMENT_CURRENCY'));
  }

  private async findCurrentPaymentForBooking(
    booking: Booking,
    passengerId?: string,
  ): Promise<PaymentTransaction | null> {
    return this.bookingPayments.findCurrentPaymentForBooking(booking, passengerId);
  }

  private async findBookingForPayment(
    payment: PaymentTransaction,
    passengerId?: string,
  ): Promise<Booking> {
    return this.bookingPayments.findBookingForPayment(payment, passengerId);
  }

  private async applyPaymentToBooking(
    booking: Booking,
    payment: PaymentTransaction,
  ): Promise<Booking> {
    return this.bookingPayments.applyPaymentToBooking(
      booking, payment, this.bookingPaymentEffects(),
    );
  }

  private bookingPaymentEffects(): BookingPaymentEffects {
    return {
      invalidateBookingCaches: (booking) => this.invalidateBookingCaches(booking),
      finalizeCompletedBooking: (booking) => this.finalizeCompletedBooking(booking),
    };
  }
  private async invalidateBookingCaches(booking: Booking): Promise<void> {
    await this.cacheService.del(CacheService.getBookingKey(booking.id));
    await this.cacheService.del(
      CacheService.getBookingsByPassengerKey(booking.passengerId),
    );
    await this.cacheService.del(
      CacheService.getBookingsByTripKey(booking.tripId),
    );
    await this.cacheService.del(CacheService.getTripKey(booking.tripId));
    if (booking.status === BookingStatus.COMPLETED) {
      // A previously full ongoing trip can be absent from the discovery list.
      await this.cacheService.del(CacheService.getTripsListKey('all'));
    }
  }

  private async notifyPassengerOfStatusChange(
    booking: Booking,
    status: BookingStatus,
    rejectionReason?: string,
  ) {
    try {
      const passenger = await this.userRepository.findOne({
        where: { id: booking.passengerId },
      });
      if (!passenger?.fcmToken) {
        this.logger.debug(
          `Passenger ${booking.passengerId} has no FCM token, skipping status notification`,
        );
        return;
      }

      const trip = await this.tripRepository.findOne({
        where: { id: booking.tripId },
      });

      const statusLabel =
        booking.status === BookingStatus.ACCEPTED
          ? 'acceptée'
          : booking.status === BookingStatus.REJECTED
            ? 'refusée'
            : booking.status === BookingStatus.CANCELLED
              ? 'annulée'
              : booking.status;

      let body = `Votre réservation pour ${trip?.departureLocation ?? '...'} → ${trip?.arrivalLocation ?? '...'} a été ${statusLabel}.`;

      if (
        booking.status === BookingStatus.REJECTED &&
        booking.rejectionReason
      ) {
        body += ` Motif: ${booking.rejectionReason}`;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        'Mise à jour de votre réservation',
        body,
        {
          bookingId: booking.id,
          tripId: booking.tripId,
          status: booking.status,
          type: [BookingStatus.ACCEPTED, BookingStatus.REJECTED].includes(
            booking.status,
          )
            ? 'booking_response'
            : 'booking_status',
          role: 'passenger',
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to send passenger notification: ${error.message}`,
        error.stack,
      );
    }
  }

  async confirmPickup(_bookingId: string, _driverId: string): Promise<Booking> {
    // Retired internal entry point: HTTP routes use transactional dual declarations.
    throw new ForbiddenException({
      code: 'RIDE_DECLARATION_REQUIRED',
      message:
        'Utilisez la confirmation du trajet pour enregistrer chaque validation séparément.',
    });
  }

  async invalidateManualRideCaches(bookingId: string) {
    const booking = await this.bookingRepository.findOneBy({ id: bookingId });
    if (booking) await this.invalidateBookingCaches(booking);
  }

  /** Durable follow-up after commit, including historical two-party declarations. */
  async finishManualRideEffects(bookingId: string, stage: RideStage) {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });
    if (!booking) return;
    if (stage === 'pickup' ? !booking.pickedUp : !booking.droppedOff) {
      await this.notifyManualRideDeclaration(booking, stage);
      return;
    }
    if (stage === 'dropoff') {
      if (
        !booking.droppedOff ||
        ![
          'manual_dual_confirmation',
          'manual_passenger_confirmation',
          'manual_driver_confirmation',
          'manual_passenger_near_destination',
        ].includes(booking.dropoffDetectionMethod ?? '')
      )
        return;
      await this.settlePaymentAfterArrival(booking);
      await this.notifySelectedEmergencyContacts(booking, 'dropoff');
      await this.notifyPassengerAboutAutomaticDropoffConfirmation(booking);
      await this.notifyDriverAboutAutomaticDropoffConfirmation(booking);
    } else {
      if (
        !booking.pickedUp ||
        ![
          'manual_dual_confirmation',
          'manual_passenger_confirmation',
          'manual_driver_confirmation',
        ].includes(booking.pickupDetectionMethod ?? '')
      )
        return;
      await this.notifySelectedEmergencyContacts(booking, 'pickup');
      await this.notifyDriverEmergencyContactsOnPickup(booking);
      await this.notifyPassengerAboutAutomaticPickupConfirmation(booking);
      await this.notifyDriverAboutAutomaticPickupConfirmation(booking);
    }
    await this.touchTripInteraction(booking.tripId);
    await this.invalidateBookingCaches(booking);
  }

  private async notifyManualRideDeclaration(
    booking: Booking,
    stage: RideStage,
  ) {
    const receipt = await this.bookingRepository
      .createQueryBuilder('b')
      .select('b.id')
      .addSelect('b.rideDeclarations')
      .where('b.id = :id', { id: booking.id })
      .getOne();
    const votes = receipt?.rideDeclarations?.[stage];
    if (!votes) return;
    const latestActor =
      !votes.passenger ||
      (votes.driver && votes.driver.receivedAt > votes.passenger.receivedAt)
        ? 'driver'
        : 'passenger';
    const recipientId =
      latestActor === 'driver' ? booking.passengerId : booking.trip.driverId;
    const recipient = await this.userRepository.findOne({
      where: { id: recipientId },
      select: ['id', 'fcmToken'],
    });
    const disputed = hasRideDispute(receipt?.rideDeclarations);
    await this.notificationService.sendNotification(
      recipient?.fcmToken ?? '',
      disputed ? 'Confirmation à vérifier' : 'Votre confirmation est attendue',
      disputed
        ? 'Les réponses ne concordent pas. Consultez le trajet et contactez l’assistance si nécessaire.'
        : `L’autre personne a déclaré ${stage === 'pickup' ? 'l’embarquement' : 'l’arrivée'}. Confirmez ce qui s’est réellement passé dans le suivi du trajet.`,
      {
        type: 'ride_confirmation_required',
        tripId: booking.tripId,
        bookingId: booking.id,
        role: latestActor === 'driver' ? 'passenger' : 'driver',
      },
      recipientId,
    );
  }

  async confirmPickupByPassenger(
    bookingId: string,
    passengerId: string,
  ): Promise<Booking> {
    this.logger.log(
      `Passenger ${passengerId} confirming pickup for booking ${bookingId}`,
    );

    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    assertPassengerCanConfirmRide(booking.trip, booking);

    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(
        'La réservation doit être acceptée avant de confirmer la prise en charge',
      );
    }

    await this.ensurePassengerKycApprovedForTrip(
      booking.trip,
      booking.passengerId,
      {
        tripId: booking.tripId,
        bookingId: booking.id,
        message:
          "Ce trajet exige une vérification d'identité approuvée avant embarquement.",
      },
    );

    if (booking.pickedUp && booking.pickedUpConfirmedByPassenger) {
      throw new BadRequestException(
        'La prise en charge est déjà confirmée par le passager',
      );
    }

    const now = new Date();
    const wasPickedUp = booking.pickedUp;
    booking.pickedUp = true;
    booking.pickedUpAt = booking.pickedUpAt ?? now;
    booking.pickedUpConfirmedByPassenger = true;
    booking.pickedUpConfirmedAt = booking.pickedUpConfirmedAt ?? now;
    await this.bookingRepository.save(booking);
    await this.touchTripInteraction(booking.tripId);

    if (!wasPickedUp) {
      await this.notifySelectedEmergencyContacts(booking, 'pickup');
      await this.notifyDriverEmergencyContactsOnPickup(booking);
    }

    // Notify driver
    await this.notifyDriverAboutPickupConfirmation(booking);

    // Invalidate cache
    await this.cacheService.del(
      CacheService.getBookingsByTripKey(booking.tripId),
    );
    await this.cacheService.del(
      CacheService.getBookingsByPassengerKey(booking.passengerId),
    );

    this.logger.log(`Pickup confirmed by passenger for booking ${bookingId}`);
    return booking;
  }

  async confirmDropoff(
    _bookingId: string,
    _driverId: string,
  ): Promise<Booking> {
    throw new ForbiddenException({
      code: 'RIDE_DECLARATION_REQUIRED',
      message:
        'Utilisez la confirmation du trajet pour enregistrer chaque validation séparément.',
    });
  }

  async confirmDropoffByPassenger(
    bookingId: string,
    passengerId: string,
    dto?: ConfirmDropoffDto,
  ): Promise<Booking> {
    this.logger.log(
      `Passenger ${passengerId} requesting dropoff for booking ${bookingId}`,
    );

    let booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    assertPassengerCanConfirmRide(booking.trip, booking);

    if (!this.hasBookingBeenPickedUpForRideProgress(booking)) {
      throw new BadRequestException(
        'La prise en charge du passager doit être confirmée avant de signaler son arrivée',
      );
    }

    if (booking.droppedOff && booking.status === BookingStatus.COMPLETED) {
      throw new BadRequestException(
        "L'arrivée a déjà été signalée au conducteur",
      );
    }

    if (dto?.paymentMode && dto.paymentMode !== booking.paymentMode) {
      booking = await this.updatePaymentMode(
        booking.id,
        passengerId,
        dto.paymentMode,
      );
    }

    const now = new Date();
    booking.pickedUp = true;
    booking.pickedUpAt = booking.pickedUpAt ?? now;
    booking.pickedUpConfirmedByPassenger = true;
    booking.pickedUpConfirmedAt = booking.pickedUpConfirmedAt ?? now;
    booking.droppedOffConfirmedByPassenger = true;
    booking.droppedOffConfirmedAt = booking.droppedOffConfirmedAt ?? now;
    booking.droppedOff = true;
    booking.droppedOffAt = booking.droppedOffAt ?? now;
    booking.dropoffDetectionMethod =
      booking.dropoffDetectionMethod ?? 'manual_passenger_recovery';
    booking.status = BookingStatus.COMPLETED;

    const completed = booking;
    await this.dataSource.transaction(async manager => {
      const trip = await manager.findOne(Trip, {
        where: { id: completed.tripId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!trip) throw new NotFoundException('Trajet introuvable.');
      assertPassengerCanConfirmRide(trip, completed);
      const result = await manager.update(Booking, {
        id: bookingId, passengerId, tripId: trip.id, status: BookingStatus.ACCEPTED, droppedOff: false,
      }, {
        pickedUp: true, pickedUpAt: completed.pickedUpAt,
        pickedUpConfirmedByPassenger: true, pickedUpConfirmedAt: completed.pickedUpConfirmedAt,
        droppedOff: true, droppedOffAt: completed.droppedOffAt,
        droppedOffConfirmedByPassenger: true, droppedOffConfirmedAt: completed.droppedOffConfirmedAt,
        dropoffDetectionMethod: completed.dropoffDetectionMethod, status: BookingStatus.COMPLETED,
      });
      if (result.affected !== 1) throw new ConflictException('Cette réservation a changé.');
      await releaseDropoffSeats(manager, trip, completed.numberOfSeats);
    });
    await this.invalidateBookingCaches(completed);
    booking = await this.settlePaymentAfterArrival(booking, passengerId);
    await this.touchTripInteraction(booking.tripId);
    await this.notifySelectedEmergencyContacts(booking, 'dropoff');

    // Notify driver
    await this.notifyDriverAboutDropoffConfirmation(booking);
    await this.notifyPassengerAboutDropoffConfirmation(booking);

    this.logger.log(`Dropoff requested by passenger for booking ${bookingId}`);
    return booking;
  }


  private detectPickupAwarenessEvents(
    booking: Booking,
  ): AutomaticRideProgressEvent[] {
    return this.awareness.detectPickupAwarenessEvents(booking);
  }

  private async detectPassengerDestinationAwarenessEvent(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.awareness.detectPassengerDestinationAwarenessEvent(booking);
  }

  async buildPassengerPickupSignal(
    passengerId: string,
    bookingId: string,
  ): Promise<AutomaticRideProgressEvent> {
    return this.awareness.buildPassengerPickupSignal(passengerId, bookingId);
  }

  async queueAutomaticRideProgressForTrip(tripId: string): Promise<void> {
    await this.automaticProgress.enqueue(tripId);
  }

  async evaluateAutomaticRideProgressForTrip(
    tripId: string,
    options: AutomaticRideProgressOptions = {},
  ): Promise<AutomaticRideProgressResult> {
    return this.automaticProgress.evaluate(tripId, options, {
      checkAndNotifyDestinationProximity: (booking) =>
        this.checkAndNotifyDestinationProximity(booking),
      detectPickupAwarenessEvents: (booking) =>
        this.detectPickupAwarenessEvents(booking),
      tryConfirmAutomaticPickup: (booking) =>
        this.tryConfirmAutomaticPickup(booking),
      tryConfirmAutomaticNoShow: (booking) =>
        this.tryConfirmAutomaticNoShow(booking),
      detectPassengerDestinationAwarenessEvent: (booking) =>
        this.detectPassengerDestinationAwarenessEvent(booking),
      tryConfirmAutomaticDropoff: (booking) =>
        this.tryConfirmAutomaticDropoff(booking),
      tryCompleteTripAtDestination: (id, bookings) =>
        this.tryCompleteTripAtDestination(id, bookings),
    });
  }



  private getDropoffPoint(booking: Booking): Point | null {
    return (
      booking.passengerDestinationPoint ?? booking.trip?.arrivalPoint ?? null
    );
  }

  private hasBookingBeenPickedUpForRideProgress(booking: Booking): boolean {
    return Boolean(
      booking.pickedUp ||
      booking.pickedUpConfirmedByPassenger ||
      booking.pickedUpAt ||
      booking.pickedUpConfirmedAt,
    );
  }

  private hasBookingBeenDroppedOffForTripEnd(booking: Booking): boolean {
    return Boolean(
      booking.status === BookingStatus.COMPLETED ||
      booking.droppedOff ||
      booking.droppedOffConfirmedByPassenger ||
      booking.droppedOffAt ||
      booking.droppedOffConfirmedAt,
    );
  }

  private async tryCompleteTripAtDestination(
    tripId: string,
    bookings: Booking[],
  ): Promise<AutomaticRideProgressEvent[]> {
    return this.automaticCompletion.tryCompleteTripAtDestination(
      tripId,
      bookings,
      {
        completeDropoff: (booking, now, method) =>
          this.completeAutomaticDropoff(booking, now, method),
        markBoardingUncertain: (booking, trip, now) =>
          this.markAutomaticBoardingUncertain(booking, trip, now),
        completePaidRequest: (id) => this.completePaidRequestTrip(id),
        afterPublishedCompletion: (trip) =>
          this.finishAutomaticTripCompletionEffects(trip),
      },
    );
  }

  private async markAutomaticBoardingUncertain(
    booking: Booking,
    trip: Trip,
    now: Date,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.automaticAbsence.markAutomaticBoardingUncertain(
      booking,
      trip,
      now,
      (updated) => this.finishAutomaticBoardingUncertainEffects(updated),
    );
  }

  private canEvaluateAutomaticProgress(booking: Booking): boolean {
    return (
      booking.status === BookingStatus.ACCEPTED &&
      booking.trip?.status === TripStatus.ACTIVE
    );
  }

  private async tryConfirmAutomaticPickup(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.automaticBoarding.tryConfirmAutomaticPickup(
      booking,
      (updated, context) => this.finishAutomaticPickupEffects(updated, context),
    );
  }

  private async tryConfirmAutomaticNoShow(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.automaticAbsence.tryConfirmAutomaticNoShow(booking, (updated) =>
      this.finishAutomaticNoShowEffects(updated),
    );
  }

  private async finishAutomaticPickupEffects(
    booking: Booking,
    context: AutomaticPickupContext,
  ): Promise<void> {
    return this.automaticEffects.finishAutomaticPickupEffects(booking, context, this.automaticRideEffectSteps());
  }

  /** Per-call compatibility bridge; shared financial/safety paths stay unchanged. */
  private automaticRideEffectSteps(): AutomaticRideEffectSteps {
    return {
      recalculateAvailableSeatsForTrip: (id) => this.recalculateAvailableSeatsForTrip(id),
      touchTripInteraction: (id) => this.touchTripInteraction(id),
      notifySelectedEmergencyContacts: (booking, event) => this.notifySelectedEmergencyContacts(booking, event),
      notifyDriverEmergencyContactsOnPickup: (booking) => this.notifyDriverEmergencyContactsOnPickup(booking),
      settlePaymentAfterArrival: (booking) => this.settlePaymentAfterArrival(booking),
      invalidateBookingCaches: (booking) => this.invalidateBookingCaches(booking),
    };
  }

  private async finishAutomaticNoShowEffects(
    savedBooking: Booking,
  ): Promise<void> {
    return this.automaticEffects.finishAutomaticNoShowEffects(savedBooking, this.automaticRideEffectSteps());
  }

  private async finishAutomaticBoardingUncertainEffects(
    savedBooking: Booking,
  ): Promise<void> {
    return this.automaticEffects.finishAutomaticBoardingUncertainEffects(savedBooking, this.automaticRideEffectSteps());
  }

  private async finishAutomaticTripCompletionEffects(
    trip: Trip,
  ): Promise<DriverTripRevenueSummary | null> {
    return this.automaticEffects.finishAutomaticTripCompletionEffects(trip);
  }
  private async tryConfirmAutomaticDropoff(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.automaticDropoff.tryConfirmAutomaticDropoff(
      booking,
      (updated) => this.finishAutomaticDropoffEffects(updated),
    );
  }

  private async completeAutomaticDropoff(
    booking: Booking,
    now: Date,
    detectionMethod: string,
  ): Promise<AutomaticRideProgressEvent | null> {
    return this.automaticDropoff.completeAutomaticDropoff(
      booking,
      now,
      detectionMethod,
      (updated) => this.finishAutomaticDropoffEffects(updated),
    );
  }

  /** Existing effects remain outside the GPS decision and its conditional SQL write. */
  private async finishAutomaticDropoffEffects(
    booking: Booking,
  ): Promise<Booking> {
    return this.automaticEffects.finishAutomaticDropoffEffects(booking, this.automaticRideEffectSteps());
  }

  private async notifySelectedEmergencyContacts(
    booking: Booking,
    eventType: 'pickup' | 'dropoff' | 'trip_end_without_dropoff',
  ): Promise<void> {
    if (!trustedContactMessagesEnabled()) return;
    try {
      const selectedContactIds = booking.safetyEmergencyContactIds ?? [];
      if (selectedContactIds.length === 0) {
        this.logger.debug(
          `No selected emergency contacts for booking ${booking.id}, skipping ${eventType} WhatsApp notification`,
        );
        return;
      }

      const trip = await this.tripRepository.findOne({
        where: { id: booking.tripId },
        relations: ['driver', 'vehicle', 'bookings', 'bookings.passenger'],
      });
      if (!trip) {
        this.logger.warn(
          `Trip not found while notifying emergency contacts for booking ${booking.id}`,
        );
        return;
      }

      const passenger =
        booking.passenger ??
        (await this.userRepository.findOne({
          where: { id: booking.passengerId },
          select: ['id', 'firstName', 'lastName'],
        }));

      const emergencyContacts =
        await this.safetyService.findAllEmergencyContacts(booking.passengerId);
      const selectedContacts = emergencyContacts.filter(
        (contact) =>
          contact.isActive &&
          !!contact.phone &&
          selectedContactIds.includes(contact.id),
      );

      if (selectedContacts.length === 0) {
        this.logger.debug(
          `Selected emergency contacts are missing/inactive for booking ${booking.id}, skipping ${eventType} WhatsApp notification`,
        );
        return;
      }

      this.logger.log(
        `[WA][EmergencyContact][${eventType}] booking=${booking.id} trip=${booking.tripId} selected=${selectedContacts.length}`,
      );

      const passengerName = passenger
        ? `${passenger.firstName} ${passenger.lastName}`.trim()
        : 'Le passager';
      const driverName = trip.driver
        ? `${trip.driver.firstName} ${trip.driver.lastName}`.trim()
        : 'Le conducteur';
      const driverPhone = trip.driver?.phone ?? null;
      const vehicleDetails = this.buildVehicleSafetyLabel(trip);
      const otherPassengerNames = this.getOtherConfirmedPassengerNames(
        trip.bookings ?? [],
        booking.passengerId,
      );
      const message = this.buildEmergencyContactSafetyMessage(
        booking,
        trip,
        passengerName,
        driverName,
        driverPhone,
        vehicleDetails,
        otherPassengerNames,
        eventType,
      );

      let success = 0;
      let failed = 0;
      for (const contact of selectedContacts) {
        this.logger.debug(
          `[WA][EmergencyContact][${eventType}] booking=${booking.id} contactId=${contact.id} phone=${contact.phone} sending...`,
        );
        const sent = await this.messagingService.sendMessage(
          contact.phone,
          message,
          {
            flow: 'booking_passenger_safety',
            eventType,
            bookingId: booking.id,
            tripId: booking.tripId,
            contactId: contact.id,
            passengerId: booking.passengerId,
          },
        );
        if (sent) {
          success += 1;
          this.logger.log(
            `[WA][EmergencyContact][${eventType}] booking=${booking.id} contactId=${contact.id} status=sent`,
          );
        } else {
          failed += 1;
          this.logger.warn(
            `[WA][EmergencyContact][${eventType}] booking=${booking.id} contactId=${contact.id} status=failed`,
          );
        }
      }

      this.logger.log(
        `[EmergencyContact][${eventType}] booking ${booking.id}: ${success} sent, ${failed} failed`,
      );
    } catch (error) {
      this.logger.warn(
        `Emergency contact WhatsApp notification skipped for booking ${booking.id} (${eventType}): ${error.message}`,
      );
    }
  }

  private buildEmergencyContactSafetyMessage(
    booking: Booking,
    trip: Trip,
    passengerName: string,
    driverName: string,
    driverPhone: string | null,
    vehicleDetails: string,
    otherPassengerNames: string[],
    eventType: 'pickup' | 'dropoff' | 'trip_end_without_dropoff',
  ): string {
    const departure = trip.departureLocation;
    const arrival = booking.passengerDestination || trip.arrivalLocation;
    const driverLabel = driverPhone
      ? `${driverName} (${driverPhone})`
      : driverName;
    const otherPassengersLabel =
      otherPassengerNames.length > 0
        ? otherPassengerNames.join(', ')
        : 'aucun autre passager confirmé';

    if (eventType === 'dropoff') {
      return [
        'ZWANGA - Mise à jour sécurité',
        `${passengerName} est bien arrive(e).`,
        `Départ : ${departure}.`,
        `Arrivee: ${arrival}.`,
        `Conducteur: ${driverLabel}.`,
        `Vehicule: ${vehicleDetails}.`,
        `Autres passagers: ${otherPassengersLabel}.`,
      ].join('\n');
    }

    if (eventType === 'trip_end_without_dropoff') {
      return [
        'ZWANGA - Alerte sécurité',
        `Le trajet est terminé mais l'arrivée de ${passengerName} n'a pas été confirmée.`,
        `Départ : ${departure}.`,
        `Arrivee: ${arrival}.`,
        `Conducteur: ${driverLabel}.`,
        `Vehicule: ${vehicleDetails}.`,
        `Autres passagers: ${otherPassengersLabel}.`,
      ].join('\n');
    }

    return [
      'ZWANGA - Mise à jour sécurité',
      `${passengerName} vient d'embarquer.`,
      `Départ : ${departure}.`,
      `Arrivee: ${arrival}.`,
      `Conducteur: ${driverLabel}.`,
      `Vehicule: ${vehicleDetails}.`,
      `Autres passagers: ${otherPassengersLabel}.`,
    ].join('\n');
  }

  private async notifyDriverEmergencyContactsOnPickup(
    booking: Booking,
  ): Promise<void> {
    if (!trustedContactMessagesEnabled()) return;
    try {
      const trip = await this.tripRepository.findOne({
        where: { id: booking.tripId },
        relations: ['driver', 'vehicle', 'bookings', 'bookings.passenger'],
      });
      if (!trip) {
        return;
      }

      const selectedContactIds = trip.driverSafetyEmergencyContactIds ?? [];
      if (selectedContactIds.length === 0) {
        return;
      }

      const emergencyContacts =
        await this.safetyService.findAllEmergencyContacts(trip.driverId);
      const selectedContacts = emergencyContacts.filter(
        (contact) =>
          contact.isActive &&
          !!contact.phone &&
          selectedContactIds.includes(contact.id),
      );

      if (selectedContacts.length === 0) {
        return;
      }

      this.logger.log(
        `[WA][DriverEmergencyContact][pickup] booking=${booking.id} trip=${booking.tripId} selected=${selectedContacts.length}`,
      );

      const passengerName = booking.passenger
        ? `${booking.passenger.firstName} ${booking.passenger.lastName}`.trim()
        : 'Un passager';
      const driverName = trip.driver
        ? `${trip.driver.firstName} ${trip.driver.lastName}`.trim()
        : 'Le conducteur';
      const vehicleDetails = this.buildVehicleSafetyLabel(trip);
      const passengerNames = this.getConfirmedPassengerNames(
        trip.bookings ?? [],
      );
      const passengersLabel =
        passengerNames.length > 0
          ? passengerNames.join(', ')
          : 'aucun passager confirmé';

      const message = [
        'ZWANGA - Mise à jour sécurité conducteur',
        `${driverName} vient de récupérer ${passengerName}.`,
        `Départ : ${trip.departureLocation}.`,
        `Arrivee: ${trip.arrivalLocation}.`,
        `Conducteur: ${driverName}.`,
        `Vehicule: ${vehicleDetails}.`,
        `Passagers: ${passengersLabel}.`,
      ].join('\n');

      let success = 0;
      let failed = 0;
      for (const contact of selectedContacts) {
        this.logger.debug(
          `[WA][DriverEmergencyContact][pickup] booking=${booking.id} contactId=${contact.id} phone=${contact.phone} sending...`,
        );
        const sent = await this.messagingService.sendMessage(
          contact.phone,
          message,
          {
            flow: 'booking_driver_safety',
            eventType: 'driver_pickup',
            bookingId: booking.id,
            tripId: booking.tripId,
            contactId: contact.id,
            driverId: trip.driverId,
          },
        );
        if (sent) {
          success += 1;
          this.logger.log(
            `[WA][DriverEmergencyContact][pickup] booking=${booking.id} contactId=${contact.id} status=sent`,
          );
        } else {
          failed += 1;
          this.logger.warn(
            `[WA][DriverEmergencyContact][pickup] booking=${booking.id} contactId=${contact.id} status=failed`,
          );
        }
      }

      this.logger.log(
        `[DriverEmergencyContact][pickup] booking ${booking.id}: ${success} sent, ${failed} failed`,
      );
    } catch (error) {
      this.logger.warn(
        `Driver emergency contact pickup notification skipped for booking ${booking.id}: ${error.message}`,
      );
    }
  }

  private buildVehicleSafetyLabel(trip: Trip): string {
    if (!trip.vehicle) {
      return 'vehicule non renseigne';
    }
    const brandModel = [trip.vehicle.brand, trip.vehicle.model]
      .filter(Boolean)
      .join(' ');
    const color = trip.vehicle.color ? `, couleur ${trip.vehicle.color}` : '';
    const plate = trip.vehicle.licensePlate
      ? `, plaque ${trip.vehicle.licensePlate}`
      : '';
    return `${brandModel || 'vehicule'}${color}${plate}`;
  }

  private getConfirmedPassengerNames(bookings: Booking[]): string[] {
    const seen = new Set<string>();
    const names: string[] = [];

    for (const booking of bookings) {
      const isConfirmedPassenger =
        booking.status === BookingStatus.ACCEPTED ||
        booking.status === BookingStatus.COMPLETED ||
        booking.pickedUp ||
        booking.pickedUpConfirmedByPassenger ||
        booking.droppedOff ||
        booking.droppedOffConfirmedByPassenger;

      if (!isConfirmedPassenger || !booking.passenger) {
        continue;
      }

      const name =
        `${booking.passenger.firstName ?? ''} ${booking.passenger.lastName ?? ''}`.trim();
      if (!name) {
        continue;
      }
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      names.push(name);
    }

    return names;
  }

  private getOtherConfirmedPassengerNames(
    bookings: Booking[],
    currentPassengerId: string,
  ): string[] {
    return this.getConfirmedPassengerNames(
      bookings.filter((booking) => booking.passengerId !== currentPassengerId),
    );
  }

  async reportBookingProblem(
    bookingId: string,
    userId: string,
    reportDto: ReportBookingProblemDto,
  ): Promise<any> {
    this.logger.log(
      `User ${userId} reporting problem for booking ${bookingId}`,
    );

    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    // Verify user is either driver or passenger
    const isDriver = booking.trip.driverId === userId;
    const isPassenger = booking.passengerId === userId;

    if (!isDriver && !isPassenger) {
      throw new ForbiddenException(
        "Vous n'êtes pas autorisé à signaler des problèmes pour cette réservation",
      );
    }

    // Determine reported user (opposite party)
    const reportedUserId = isDriver
      ? booking.passengerId
      : booking.trip.driverId;

    // Create report using SafetyService
    const report = await this.safetyService.createUserReport(userId, {
      reportedUserId,
      reason: reportDto.reason,
      description: reportDto.description,
      tripId: booking.tripId,
      bookingId: booking.id,
    });

    this.logger.log(
      `Problem reported for booking ${bookingId} by user ${userId}`,
    );
    return report;
  }

  private async notifyDriverAboutPassengerInterruptionRequest(
    booking: Booking,
    request: PassengerTripInterruptionRequest,
  ): Promise<void> {
    try {
      const driver = await this.userRepository.findOne({
        where: { id: booking.trip.driverId },
        select: ['id', 'fcmToken', 'firstName'],
      });

      if (!driver?.fcmToken) {
        return;
      }

      const passengerName = booking.passenger
        ? `${booking.passenger.firstName} ${booking.passenger.lastName}`.trim()
        : 'Un passager';

      await this.notificationService.sendNotification(
        driver.fcmToken,
        "Demande d'interruption",
        booking.isGuestRide ? 'Le passager invité demande une descente d’urgence.' : `${passengerName} demande a descendre avant sa destination.`,
        {
          type: 'passenger_trip_interruption_requested',
          bookingId: booking.id,
          tripId: booking.tripId,
          requestId: request.id,
          role: 'driver',
        },
        booking.trip.driverId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify driver about passenger interruption request: ${error.message}`,
        error.stack,
      );
    }
  }

  private async notifyPassengerAboutPassengerInterruptionDecision(
    booking: Booking,
    approved: boolean,
  ): Promise<void> {
    try {
      const passenger = await this.userRepository.findOne({
        where: { id: booking.passengerId },
        select: ['id', 'fcmToken', 'firstName'],
      });

      if (!passenger?.fcmToken) {
        return;
      }

      await this.notificationService.sendNotification(
        passenger.fcmToken,
        approved ? 'Interruption confirmee' : 'Interruption refusee',
        approved
          ? 'Le conducteur a confirmé votre descente avant destination.'
          : "Le conducteur a refusé votre demande d'interruption.",
        {
          type: approved
            ? 'passenger_trip_interruption_confirmed'
            : 'passenger_trip_interruption_rejected',
          bookingId: booking.id,
          tripId: booking.tripId,
          role: 'passenger',
        },
        booking.passengerId,
      );
    } catch (error) {
      this.logger.error(
        `Failed to notify passenger about interruption decision: ${error.message}`,
        error.stack,
      );
    }
  }

  private async notifyPassengerAboutPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutPickupConfirmation(booking);
  }

  private async notifyDriverAboutPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyDriverAboutPickupConfirmation(booking);
  }

  private async notifyPassengerAboutDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutDropoffConfirmation(booking);
  }

  private async notifyDriverAboutDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyDriverAboutDropoffConfirmation(booking);
  }

  private async notifyPassengerAboutAutomaticNoShow(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutAutomaticNoShow(booking);
  }

  private async notifyPassengerAboutAutomaticBoardingUncertain(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutAutomaticBoardingUncertain(booking);
  }

  private async notifyPassengerAboutAutomaticPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutAutomaticPickupConfirmation(booking);
  }

  private async notifyDriverAboutAutomaticPickupConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyDriverAboutAutomaticPickupConfirmation(booking);
  }

  private async notifyPassengerAboutAutomaticDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyPassengerAboutAutomaticDropoffConfirmation(booking);
  }

  private async notifyDriverAboutAutomaticDropoffConfirmation(
    booking: Booking,
  ): Promise<void> {
    return this.rideNotifications.notifyDriverAboutAutomaticDropoffConfirmation(booking);
  }

  async getWhatsAppNotificationData(
    bookingId: string,
    passengerId: string,
    sendDto: SendWhatsAppNotificationDto,
  ): Promise<{
    message: string;
    contacts: Array<{ id: string; name: string; phone: string }>;
    tripDetails: {
      departureLocation: string;
      arrivalLocation: string;
      departureDate: Date;
      vehicleColor: string;
      licensePlate: string;
      driverName: string;
      driverPhone: string;
    };
  }> {
    this.logger.log(
      `Getting WhatsApp notification data for booking ${bookingId} by passenger ${passengerId}`,
    );

    // Vérifier que la réservation appartient au passager
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, passengerId },
      relations: ['trip', 'trip.driver', 'trip.vehicle', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException('Réservation non trouvée');
    }

    // Vérifier que la réservation est acceptée
    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(
        'Vous ne pouvez envoyer des notifications que pour une réservation acceptée',
      );
    }

    // Récupérer les contacts d'urgence
    const emergencyContacts =
      await this.safetyService.findAllEmergencyContacts(passengerId);
    const selectedContacts = emergencyContacts.filter((contact) =>
      sendDto.emergencyContactIds.includes(contact.id),
    );

    if (selectedContacts.length !== sendDto.emergencyContactIds.length) {
      throw new BadRequestException(
        "Certains contacts d'urgence sélectionnés n'existent pas",
      );
    }

    // Vérifier que tous les contacts sont actifs
    const inactiveContacts = selectedContacts.filter(
      (contact) => !contact.isActive,
    );
    if (inactiveContacts.length > 0) {
      throw new BadRequestException(
        `Certains contacts d'urgence ne sont pas actifs: ${inactiveContacts.map((c) => c.name).join(', ')}`,
      );
    }

    // Récupérer les informations du véhicule
    booking.safetyEmergencyContactIds = selectedContacts.map(
      (contact) => contact.id,
    );
    await this.bookingRepository.save(booking);
    this.logger.log(
      `Saved ${booking.safetyEmergencyContactIds.length} emergency contact(s) for booking ${booking.id}`,
    );

    const trip = booking.trip;
    if (!trip.vehicle) {
      throw new BadRequestException('Aucun véhicule associé à ce trajet');
    }

    const vehicle = trip.vehicle;
    const driver =
      trip.driver ||
      (await this.userRepository.findOne({ where: { id: trip.driverId } }));
    const passenger =
      booking.passenger ||
      (await this.userRepository.findOne({ where: { id: passengerId } }));

    if (!driver) {
      throw new NotFoundException('Conducteur non trouvé');
    }

    if (!passenger) {
      throw new NotFoundException('Passager non trouvé');
    }

    // Générer le message WhatsApp
    const message = this.messagingService.generateTripNotificationMessage({
      passengerName: `${passenger.firstName} ${passenger.lastName}`,
      departureLocation: trip.departureLocation,
      arrivalLocation: trip.arrivalLocation,
      departureDate: trip.departureDate,
      vehicleColor: vehicle.color,
      licensePlate: vehicle.licensePlate,
      driverName: `${driver.firstName} ${driver.lastName}`,
      driverPhone: driver.phone,
    });

    // Retourner les données pour le frontend
    return {
      message,
      contacts: selectedContacts.map((contact) => ({
        id: contact.id,
        name: contact.name,
        phone: contact.phone,
      })),
      tripDetails: {
        departureLocation: trip.departureLocation,
        arrivalLocation: trip.arrivalLocation,
        departureDate: trip.departureDate,
        vehicleColor: vehicle.color,
        licensePlate: vehicle.licensePlate,
        driverName: `${driver.firstName} ${driver.lastName}`,
        driverPhone: driver.phone,
      },
    };
  }

  async updatePassengerLocation(
    passengerId: string,
    bookingId: string,
    updateLocationDto: UpdatePassengerLocationDto,
    options: { deferProgress?: boolean } = {},
  ): Promise<{
    tripId: string;
    bookingId: string;
    coordinates: [number, number];
    updatedAt: Date;
    autoProgress: AutomaticRideProgressResult;
    ignoredAsOutOfOrder?: boolean;
  }> {
    const booking = await this.findPassengerTrackingBooking(
      bookingId,
      passengerId,
    );

    this.assertPassengerLocationWritable(booking);

    // Construire le point de position
    const currentCoordinate = normalizeCoordinateForTrip(
      updateLocationDto.latitude,
      updateLocationDto.longitude,
      booking.trip,
    );
    if (!currentCoordinate) {
      throw new BadRequestException(
        'Position passager invalide ou incohérente avec le trajet',
      );
    }

    // Mettre à jour la position
    const observedAt = normalizeLocationRecordedAt(
      updateLocationDto.recordedAt,
    );
    const previousTimestamp = booking.passengerLastLocationUpdateAt
      ? new Date(booking.passengerLastLocationUpdateAt).getTime()
      : 0;
    if (previousTimestamp >= observedAt.getTime()) {
      const autoProgress = await this.progressAfterPassengerLocation(
        booking.tripId,
        options.deferProgress,
      );
      const existingCoordinates = booking.passengerCurrentLocation?.coordinates;
      return {
        tripId: booking.tripId,
        bookingId: booking.id,
        coordinates: [
          Number(existingCoordinates?.[0] ?? currentCoordinate.longitude),
          Number(existingCoordinates?.[1] ?? currentCoordinate.latitude),
        ],
        updatedAt: booking.passengerLastLocationUpdateAt!,
        autoProgress,
        ignoredAsOutOfOrder: true,
      };
    }

    const passengerCurrentLocation =
      buildPointFromCoordinate(currentCoordinate);
    const saved = await persistPassengerLocation(this.bookingRepository, {
      bookingId: booking.id,
      tripId: booking.tripId,
      ownerId: passengerId,
      longitude: currentCoordinate.longitude,
      latitude: currentCoordinate.latitude,
      observedAt,
    });
    if (!saved) {
      const latestBooking = await this.findPassengerTrackingBooking(
        booking.id,
        passengerId,
      );
      // Dropoff may commit after the first read but before the conditional
      // write. Revalidate scoped state before returning any coordinates.
      this.assertPassengerLocationWritable(latestBooking);
      if (
        latestBooking.tripId !== booking.tripId ||
        !latestBooking.passengerLastLocationUpdateAt ||
        !(
          latestBooking.passengerLastLocationUpdateAt.getTime() >=
          observedAt.getTime()
        )
      ) {
        throw new ConflictException(
          'La position n’a pas été enregistrée. Réessayez.',
        );
      }
      const autoProgress = await this.progressAfterPassengerLocation(
        booking.tripId,
        options.deferProgress,
      );
      const existingCoordinates =
        latestBooking.passengerCurrentLocation?.coordinates;
      return {
        tripId: booking.tripId,
        bookingId: booking.id,
        coordinates: [
          Number(existingCoordinates?.[0] ?? currentCoordinate.longitude),
          Number(existingCoordinates?.[1] ?? currentCoordinate.latitude),
        ],
        updatedAt: latestBooking.passengerLastLocationUpdateAt!,
        autoProgress,
        ignoredAsOutOfOrder: true,
      };
    }

    booking.passengerCurrentLocation = passengerCurrentLocation;
    booking.passengerLastLocationUpdateAt = observedAt;
    await this.locationHistoryService.recordPassengerLocation(
      booking.id,
      currentCoordinate.latitude,
      currentCoordinate.longitude,
      booking.passengerLastLocationUpdateAt,
      {
        accuracyMeters: updateLocationDto.accuracy,
        speedMetersPerSecond: updateLocationDto.speed,
        headingDegrees: updateLocationDto.heading,
        samples: updateLocationDto.samples?.filter((s) =>
          normalizeCoordinateForTrip(s.latitude, s.longitude, booking.trip),
        ),
      },
    );
    // The trip activity timestamp was persisted atomically with this GPS.
    // Vérifier la proximité de la destination et notifier si nécessaire
    if (!options.deferProgress)
      await this.checkAndNotifyDestinationProximity(booking);
    // The accepted GPS and durable job were committed by the same statement.
    const autoProgress = options.deferProgress
      ? { tripId: booking.tripId, events: [] }
      : await this.evaluateAutomaticRideProgressForTrip(booking.tripId);

    const responseCoordinates: [number, number] = [
      currentCoordinate.longitude,
      currentCoordinate.latitude,
    ];

    return {
      tripId: booking.tripId,
      bookingId: booking.id,
      coordinates: responseCoordinates,
      updatedAt: booking.passengerLastLocationUpdateAt!,
      autoProgress,
    };
  }

  private findPassengerTrackingBooking(
    bookingId: string,
    passengerId: string,
  ): Promise<Booking | null> {
    return readPassengerTrackingBooking(
      this.bookingRepository,
      bookingId,
      passengerId,
    );
  }

  /** Called only on bookings loaded with a passengerId ownership predicate. */
  private assertPassengerLocationWritable(
    booking: Booking | null,
  ): asserts booking is Booking {
    if (!booking) {
      throw new NotFoundException(
        "Réservation non trouvée ou vous n'êtes pas le passager",
      );
    }
    if (booking.status === BookingStatus.COMPLETED) {
      throw new TrackingStateChangedException(booking.tripId, booking.id);
    }
    if (
      ![BookingStatus.ACCEPTED, BookingStatus.NO_SHOW].includes(booking.status)
    ) {
      throw new BadRequestException(
        'Seules les réservations acceptées ou récupérables peuvent partager leur position',
      );
    }
    if (booking.trip?.status !== TripStatus.ACTIVE) {
      if (booking.trip?.status === TripStatus.COMPLETED) {
        throw new TrackingStateChangedException(
          booking.tripId,
          booking.id,
          'Le trajet doit être actif pour partager la position',
        );
      }
      throw new BadRequestException(
        'Le trajet doit être actif pour partager la position',
      );
    }
  }

  /** Preserve the response shape while deferring progression until after the GPS ACK. */
  private async progressAfterPassengerLocation(
    tripId: string,
    defer = false,
  ): Promise<AutomaticRideProgressResult> {
    if (!defer) return this.evaluateAutomaticRideProgressForTrip(tripId);
    await this.queueAutomaticRideProgressForTrip(tripId);
    return { tripId, events: [] };
  }

  private async touchTripInteraction(tripId: string): Promise<void> {
    try {
      await this.tripRepository
        .createQueryBuilder()
        .update(Trip)
        .set({ updatedAt: () => 'CURRENT_TIMESTAMP' } as any)
        .where('id = :tripId', { tripId })
        .execute();
    } catch (error) {
      this.logger.warn(
        `Unable to refresh interaction timestamp for trip ${tripId}: ${error.message}`,
      );
    }
  }


  /**
   * Vérifie si le passager est proche de sa destination et envoie les notifications si nécessaire
   */
  private async checkAndNotifyDestinationProximity(
    booking: Booking,
  ): Promise<void> {
    return this.awareness.checkAndNotifyDestinationProximity(booking);
  }

  /**
   * Envoie les notifications de proximité au conducteur et au passager
   */
  private async notifyDestinationProximity(
    booking: Booking,
    distanceMeters: number,
  ): Promise<void> {
    return this.rideNotifications.notifyDestinationProximity(booking, distanceMeters);
  }

  async getPassengersLocations(
    tripId: string,
    driverId: string,
  ): Promise<
    Array<{
      bookingId: string;
      passengerId: string;
      passengerName: string;
      coordinates: [number, number] | null;
      lastLocationUpdateAt: Date | null;
    }>
  > {
    this.logger.log(
      `Getting passengers locations for trip ${tripId} by driver ${driverId}`,
    );

    // Vérifier que l'utilisateur est le conducteur du trajet
    const trip = await this.tripRepository.findOne({
      where: { id: tripId, driverId },
    });

    if (!trip) {
      throw new NotFoundException(
        "Trajet non trouvé ou vous n'êtes pas le conducteur",
      );
    }

    // Récupérer toutes les réservations acceptées pour ce trajet
    const acceptedBookings = await this.bookingRepository.find({
      where: {
        tripId,
        status: BookingStatus.ACCEPTED,
      },
      relations: ['passenger'],
      select: [
        'id',
        'passengerId',
        'passengerCurrentLocation',
        'passengerLastLocationUpdateAt',
      ],
    });

    // Convertir les positions en coordonnées
    const now = new Date();

    return acceptedBookings.map((booking) => {
      let coordinates: [number, number] | null = null;
      let lastLocationUpdateAt: Date | null = null;

      const coordinate = this.pointToLatLng(booking.passengerCurrentLocation);
      if (
        coordinate &&
        this.isFreshLocationUpdate(
          booking.passengerLastLocationUpdateAt,
          now,
        ) &&
        isCoordinateAllowedForTrip(coordinate, trip)
      ) {
        coordinates = [coordinate.longitude, coordinate.latitude];
        lastLocationUpdateAt = booking.passengerLastLocationUpdateAt;
      }

      return {
        bookingId: booking.id,
        passengerId: booking.passengerId,
        passengerName: booking.passenger
          ? `${booking.passenger.firstName} ${booking.passenger.lastName}`
          : 'Passager inconnu',
        coordinates,
        lastLocationUpdateAt,
      };
    });
  }
}
