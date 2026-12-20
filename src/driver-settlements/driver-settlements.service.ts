import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { runScheduledTask } from '../common/scheduled-task';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { PayoutRetry } from '../payments/entities/payout-retry.entity';
import { PayoutRetryContext, recordPayoutRetry, validatePayoutRetrySource } from '../payments/payout-retry';
import { DataSource, EntityManager, In, IsNull, Not, Repository } from 'typeorm';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { NotificationService } from '../notifications/notifications.service';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { FlexPayCallbackDto } from '../payments/dto/payment.dto';
import { PaymentsService } from '../payments/payments.service';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { User, UserStatus } from '../users/entities/user.entity';
import {
  DriverEarning,
  DriverEarningStatus,
} from './entities/driver-earning.entity';
import {
  DriverPayout,
  DriverPayoutStatus,
} from './entities/driver-payout.entity';
import { RequestDriverPayoutDto } from './dto/driver-settlement.dto';
import { getPayoutFailureMessage, normalizePayoutPhone, PAYOUT_MESSAGES } from '../payments/payout-policy';
import { type ClientPaymentTransaction, toClientPayment } from '../payments/payment-client-projection';
import { settleCashSubsidy } from './cash-subsidy-settlement';
import { upgradePaidCashSubsidy, earningReconciliationRequired } from './paid-cash-subsidy';
import { sumConfirmedDriverCash } from './driver-cash-summary';
import { loadHistoryPage, type HistoryPageDto } from '../common/pagination/history-page';
import { DriverPayoutEvent } from './entities/driver-payout-event.entity';
import { payoutRecoveryState, payoutReviewDelay } from './driver-payout-recovery.policy';
import { DRIVER_FINANCE } from '../driver-finance/driver-finance.policy';
import { hasCurrentApprovedIdentity } from '../users/current-identity';
import { earningForClient, spendableEarning } from '../asset-credit/earning-credit';
import { assertNoSubsidyPayoutHold, hasSubsidyPayoutHold, WITHDRAWABLE_EARNINGS_SUM_SQL } from './subsidy-payout-guard';

export interface DriverSettlementSummary {
  availableBalance: number;
  pendingPayoutBalance: number;
  paidBalance: number;
  /** Passenger cash already received; never part of the withdrawable balance. */
  cashReceivedAmount: number;
  currency: string;
  commissionRate: number;
  kycApproved: boolean;
  payoutPhone: string | null;
  minimumPayoutAmount: number;
}

export interface DriverTripRevenueSummary {
  tripId: string;
  currency: string;
  commissionRate: number;
  grossTripAmount: number;
  confirmedAmount: number;
  creditPendingAmount: number;
  ledgerVerified: true;
  cashReceivedAmount: number;
  cashToCollectAmount: number;
  electronicPendingAmount: number;
  pointsPendingAmount: number;
  zwangaSubsidyAmount: number;
  totalExpectedAmount: number;
  completedBookings: number;
  generatedAt: string;
}

export interface DriverBookingRevenueSummary extends DriverTripRevenueSummary {
  bookingId: string;
  dropoffConfirmed: boolean;
}

export type DriverPayoutResponse = Omit<DriverPayout, 'paymentTransaction'> & {
  paymentTransaction: ClientPaymentTransaction | null;
  orderNumber: string | null;
  paymentMessage: string | null;
  reference: string | null;
  requiresReview: boolean;
};

@Injectable()
export class DriverSettlementsService implements OnModuleInit {
  private readonly logger = new Logger(DriverSettlementsService.name);
  private readonly PAYOUT_RELATED_ENTITY_TYPE = 'driver_payout';
  private readonly DEFAULT_CURRENCY = 'CDF';
  private readonly DEFAULT_MINIMUM_PAYOUT_AMOUNT = 1;
  private readonly ORPHAN_PAYOUT_GRACE_MS = 15 * 60 * 1000;
  private payoutReconciliationRunning = false;

  constructor(
    @InjectRepository(DriverEarning)
    private readonly earningRepository: Repository<DriverEarning>,
    @InjectRepository(DriverPayout)
    private readonly payoutRepository: Repository<DriverPayout>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(KycDocument)
    private readonly kycRepository: Repository<KycDocument>,
    @InjectRepository(Booking)
    private readonly bookingRepository: Repository<Booking>,
    @InjectRepository(Trip)
    private readonly tripRepository: Repository<Trip>,
    private readonly configService: ConfigService,
    private readonly paymentsService: PaymentsService,
    private readonly dataSource: DataSource,
    private readonly notificationService: NotificationService,
  ) {}

  onModuleInit() {
    this.paymentsService.registerSettlement?.(
      PaymentPurpose.DRIVER_PAYOUT,
      async (payment) => {
        await this.applyPaymentToPayout(payment);
      },
    );
  }

  async getSummary(driverId: string): Promise<DriverSettlementSummary> {
    const currency = this.getCurrency();
    const [
      availableBalance,
      pendingPayoutBalance,
      paidBalance,
      kycApproved,
      driver,
      cashReceivedAmount,
    ] = await Promise.all([
      this.getAvailableBalance(driverId),
      this.sumPayouts(driverId, [
        DriverPayoutStatus.PENDING,
        DriverPayoutStatus.INITIATED,
      ]),
      this.sumPayouts(driverId, [DriverPayoutStatus.SUCCEEDED]),
      hasCurrentApprovedIdentity(this.kycRepository, driverId),
      this.userRepository.findOne({ where: { id: driverId } }),
      sumConfirmedDriverCash(this.bookingRepository, driverId, currency),
    ]);

    return {
      availableBalance,
      pendingPayoutBalance,
      paidBalance,
      currency,
      cashReceivedAmount,
      commissionRate: this.getCommissionRate(),
      kycApproved,
      payoutPhone: driver?.phone ?? null,
      minimumPayoutAmount: this.getMinimumPayoutAmount(),
    };
  }

  async findDriverEarnings(driverId: string): Promise<DriverEarning[]> {
    const earnings = await this.earningRepository.find({
      where: { driverId },
      order: { createdAt: 'DESC' },
    });
    return earnings.map(earningForClient);
  }

  async findDriverEarningsPage(driverId: string, options: HistoryPageDto) {
    const page = await loadHistoryPage(this.earningRepository.createQueryBuilder('entry')
      .where('entry.driverId = :driverId', { driverId }), options, 'COALESCE(entry.availableAt, entry.createdAt)');
    return { ...page, data: page.data.map(earningForClient) };
  }

  async findDriverPayoutsPage(driverId: string, options: HistoryPageDto) {
    const page = await loadHistoryPage(this.payoutRepository.createQueryBuilder('entry')
      .leftJoinAndSelect('entry.paymentTransaction', 'payment')
      .leftJoinAndSelect('entry.paymentTransaction', 'paymentTransaction')
      .where('entry.driverId = :driverId', { driverId }), options);
    return { ...page, data: page.data.map(payout => this.formatPayoutForClient(payout)) };
  }

  async findDriverPayouts(driverId: string): Promise<DriverPayoutResponse[]> {
    const payouts = await this.payoutRepository.find({
      where: { driverId },
      relations: ['paymentTransaction'],
      order: { createdAt: 'DESC' },
    });
    return payouts.map((payout) => this.formatPayoutForClient(payout));
  }

  async getTripRevenueSummary(
    driverId: string,
    tripId: string,
  ): Promise<DriverTripRevenueSummary> {
    const trip = await this.tripRepository.findOne({
      where: { id: tripId, driverId },
      select: ['id', 'driverId', 'pricePerSeat', 'isFree'],
    });
    if (!trip) {
      throw new NotFoundException(
        "Trajet introuvable ou vous n'en êtes pas le conducteur",
      );
    }

    const [bookings, earnings] = await Promise.all([
      this.bookingRepository.find({ where: { tripId } }),
      this.earningRepository.find({ where: { tripId, driverId } }),
    ]);
    return this.buildTripRevenueSummary(trip, bookings, earnings);
  }

  async getBookingRevenueSummary(driverId: string, bookingId: string): Promise<DriverBookingRevenueSummary> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId, trip: { driverId } },
      relations: ['trip'],
    });
    if (!booking || booking.trip?.driverId !== driverId) {
      throw new NotFoundException('Réservation introuvable pour ce conducteur');
    }
    // Read only this booking and its persisted ledger, never the whole trip total.
    const earnings = await this.earningRepository.find({
      where: { bookingId, driverId, tripId: booking.tripId },
    });
    return {
      ...this.buildTripRevenueSummary(booking.trip, [booking], earnings),
      bookingId: booking.id,
      dropoffConfirmed: this.hasCompletedRide(booking),
    };
  }

  async notifyDriverTripRevenue(
    driverId: string,
    tripId: string,
  ): Promise<DriverTripRevenueSummary | null> {
    try {
      const summary = await this.getTripRevenueSummary(driverId, tripId);
      const title = 'Votre gain du trajet';
      const body = this.buildTripRevenueNotificationBody(summary);
      await this.notificationService.sendNotificationToUser(
        driverId,
        title,
        body,
        {
          type: 'driver_trip_revenue',
          role: 'driver',
          driverId,
          tripId,
          currency: summary.currency,
          grossTripAmount: summary.grossTripAmount,
          confirmedAmount: summary.confirmedAmount,
          creditPendingAmount: summary.creditPendingAmount,
          ledgerVerified: summary.ledgerVerified,
          cashReceivedAmount: summary.cashReceivedAmount,
          cashToCollectAmount: summary.cashToCollectAmount,
          electronicPendingAmount: summary.electronicPendingAmount,
          pointsPendingAmount: summary.pointsPendingAmount,
          zwangaSubsidyAmount: summary.zwangaSubsidyAmount,
          totalExpectedAmount: summary.totalExpectedAmount,
        },
      );
      return summary;
    } catch (error) {
      this.logger.error(
        `DRIVER_TRIP_REVENUE_NOTIFICATION_FAILED tripId=${tripId} driverId=${driverId} reason=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  private buildTripRevenueSummary(
    trip: Trip,
    bookings: Booking[],
    earnings: DriverEarning[],
  ): DriverTripRevenueSummary {
    const commissionRate = this.getCommissionRate();
    const currency = this.getCurrency();
    let grossTripAmount = 0;
    let confirmedAmount = 0;
    let creditPendingAmount = 0;
    const earningsByBooking = new Map(earnings.map((earning) => [earning.bookingId, earning]));
    let cashToCollectAmount = 0;
    let cashReceivedAmount = 0;
    let electronicPendingAmount = 0;
    let pointsPendingAmount = 0;
    let zwangaSubsidyAmount = 0;
    let completedBookings = 0;

    for (const booking of bookings) {
      if (!this.hasCompletedRide(booking)) {
        continue;
      }

      const grossAmount = this.resolveTripBookingGrossAmount(booking, trip);
      if (grossAmount <= 0) {
        continue;
      }

      completedBookings += 1;
      grossTripAmount += grossAmount;
      zwangaSubsidyAmount += this.resolveBookingSubsidyAmount(booking);
      const earning = earningsByBooking.get(booking.id);
      if (earning && [DriverEarningStatus.AVAILABLE, DriverEarningStatus.PAID].includes(earning.status)) {
        confirmedAmount += spendableEarning(earning);
      }
      if (booking.paymentMode === TripPaymentMode.CASH) {
        const cashAmount = this.resolveTripBookingPassengerAmount(booking, trip);
        // Receipt evidence is separate from the earnings ledger. Cash never credits it.
        const receiptAmount = booking.cashReceivedAt ? Number(booking.cashReceivedAmount) : 0;
        const received = Number.isFinite(receiptAmount)
          ? this.roundMoney(Math.min(cashAmount, Math.max(0, receiptAmount))) : 0;
        cashReceivedAmount += received;
        cashToCollectAmount += cashAmount - received;
        if (!earning) creditPendingAmount += this.resolveCashSubsidyEarningAmount(booking);
        continue;
      }

      const netAmount = this.roundMoney(grossAmount - this.bookingCommission(booking, grossAmount, commissionRate));
      if (!earning && booking.paymentStatus === BookingPaymentStatus.SUCCEEDED) {
        creditPendingAmount += netAmount;
      } else if (!earning && booking.paymentMode === TripPaymentMode.ELECTRONIC) {
        electronicPendingAmount += netAmount;
      } else if (!earning && booking.paymentMode === TripPaymentMode.POINTS) {
        pointsPendingAmount += netAmount;
      }
    }

    grossTripAmount = this.roundMoney(grossTripAmount);
    confirmedAmount = this.roundMoney(confirmedAmount);
    creditPendingAmount = this.roundMoney(creditPendingAmount);
    cashToCollectAmount = this.roundMoney(cashToCollectAmount);
    cashReceivedAmount = this.roundMoney(cashReceivedAmount);
    electronicPendingAmount = this.roundMoney(electronicPendingAmount);
    pointsPendingAmount = this.roundMoney(pointsPendingAmount);
    zwangaSubsidyAmount = this.roundMoney(zwangaSubsidyAmount);

    return {
      tripId: trip.id,
      currency,
      commissionRate,
      grossTripAmount,
      confirmedAmount,
      creditPendingAmount,
      ledgerVerified: true,
      cashReceivedAmount,
      cashToCollectAmount,
      electronicPendingAmount,
      pointsPendingAmount,
      zwangaSubsidyAmount,
      totalExpectedAmount: this.roundMoney(
        confirmedAmount + creditPendingAmount + cashReceivedAmount + cashToCollectAmount + electronicPendingAmount + pointsPendingAmount,
      ),
      completedBookings,
      generatedAt: new Date().toISOString(),
    };
  }

  private hasCompletedRide(booking: Booking): boolean {
    if (![BookingStatus.ACCEPTED, BookingStatus.COMPLETED].includes(booking.status)) return false;
    return Boolean(
      booking.status === BookingStatus.COMPLETED ||
      booking.droppedOff ||
      booking.droppedOffConfirmedByPassenger ||
      booking.droppedOffAt ||
      booking.droppedOffConfirmedAt,
    );
  }

  private resolveTripBookingGrossAmount(booking: Booking, trip: Trip): number {
    const persistedGrossAmount = Number(booking.grossPaymentAmount);
    if (
      booking.grossPaymentAmount !== null &&
      booking.grossPaymentAmount !== undefined &&
      Number.isFinite(persistedGrossAmount) &&
      persistedGrossAmount >= 0
    ) {
      return this.roundMoney(persistedGrossAmount);
    }

    const persistedAmount = Number(booking.paymentAmount);
    if (booking.paymentAmount !== null && booking.paymentAmount !== undefined &&
        Number.isFinite(persistedAmount) && persistedAmount >= 0) {
      return this.roundMoney(persistedAmount);
    }

    if (trip.isFree) {
      return 0;
    }

    const pricePerSeat = Number(
      trip.pricePerSeat ?? booking.trip?.pricePerSeat,
    );
    const seats = Math.max(1, Number(booking.numberOfSeats) || 1);
    return Number.isFinite(pricePerSeat) && pricePerSeat > 0
      ? this.roundMoney(pricePerSeat * seats)
      : 0;
  }

  private resolveTripBookingPassengerAmount(
    booking: Booking,
    trip: Trip,
  ): number {
    const persistedAmount = Number(booking.paymentAmount);
    if (Number.isFinite(persistedAmount) && persistedAmount >= 0) {
      return this.roundMoney(persistedAmount);
    }

    return this.resolveTripBookingGrossAmount(booking, trip);
  }

  private resolveBookingSubsidyAmount(booking: Booking): number {
    if (!booking.firstTripSubsidyApplied) {
      return 0;
    }

    const persistedSubsidyAmount = Number(booking.zwangaSubsidyAmount);
    if (Number.isFinite(persistedSubsidyAmount) && persistedSubsidyAmount > 0) {
      return this.roundMoney(persistedSubsidyAmount);
    }

    const grossAmount = Number(booking.grossPaymentAmount ?? 0);
    const passengerAmount = Number(booking.paymentAmount ?? 0);
    if (
      Number.isFinite(grossAmount) &&
      Number.isFinite(passengerAmount) &&
      grossAmount > passengerAmount
    ) {
      return this.roundMoney(grossAmount - passengerAmount);
    }

    return 0;
  }

  private resolveCashSubsidyEarningAmount(booking: Booking): number {
    return booking.paymentMode === TripPaymentMode.CASH
      ? this.resolveBookingSubsidyAmount(booking) + Number(booking.mixedTokenAmount ?? 0) * (1 - this.getCommissionRate())
      : 0;
  }

  /** Same transaction as the passenger debit, with the booking locked. */
  async recordMixedCashEarningWithManager(manager: EntityManager, before: Booking, after: Booking): Promise<void> {
    const existing = await manager.findOne(DriverEarning, {
      where: { bookingId: after.id }, lock: { mode: 'pessimistic_write' },
    });
    if (!existing) {
      await this.recordCompletedBookingEarningWithManager(manager, after);
      return;
    }
    // Preserve the existing subsidy. Payouts subtract from aggregate earnings;
    // increasing this AVAILABLE entry adds only the newly funded token portion.
    this.assertEarningMatchesBooking(existing, before);
    const next = this.buildEarningData(after);
    if (!next || existing.status !== DriverEarningStatus.AVAILABLE || Number(next.netAmount) < Number(existing.netAmount))
      throw new BadRequestException('Ce règlement nécessite une vérification des gains. Choisissez un autre mode.');
    await manager.save(DriverEarning, { ...existing, ...next, availableAt: existing.availableAt });
  }

  private buildTripRevenueNotificationBody(
    summary: DriverTripRevenueSummary,
  ): string {
    const parts: string[] = [];
    if (summary.confirmedAmount > 0) {
      parts.push(
        `${this.formatMoney(summary.confirmedAmount)} ${summary.currency} crédités dans vos gains`,
      );
    }
    if (summary.cashReceivedAmount > 0) {
      parts.push(
        `${this.formatMoney(summary.cashReceivedAmount)} ${summary.currency} reçus du passager en cash`,
      );
    }
    if (summary.cashToCollectAmount > 0) {
      parts.push(
        `${this.formatMoney(summary.cashToCollectAmount)} ${summary.currency} à recevoir du passager en cash`,
      );
    }
    if (summary.electronicPendingAmount > 0) {
      parts.push(
        `${this.formatMoney(summary.electronicPendingAmount)} ${summary.currency} en attente du paiement électronique`,
      );
    }
    if (summary.pointsPendingAmount > 0) {
      parts.push(`${this.formatMoney(summary.pointsPendingAmount)} ${summary.currency} en attente du paiement en jetons`);
    }
    if (summary.zwangaSubsidyAmount > 0) {
      parts.push(
        `${this.formatMoney(summary.zwangaSubsidyAmount)} ${summary.currency} pris en charge par Zwanga`,
      );
    }

    if (summary.creditPendingAmount > 0) {
      parts.push(`${this.formatMoney(summary.creditPendingAmount)} ${summary.currency} en attente de crédit dans vos gains`);
    }
    return parts.length > 0
      ? `${parts.join('. ')}.`
      : `Aucun montant à encaisser pour ce trajet (0 ${summary.currency}).`;
  }

  private formatMoney(value: number): string {
    return this.roundMoney(value).toLocaleString('fr-FR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  }

  async recordCompletedBookingEarning(
    booking: Booking,
  ): Promise<DriverEarning | null> {
    if (booking.paymentMode === TripPaymentMode.CASH) {
      const result = await settleCashSubsidy(this.dataSource, booking.id, (manager, currentBooking) =>
        this.recordCompletedBookingEarningWithManager(manager, currentBooking),
      );
      if (result.created && result.earning) {
        // Notify only after COMMIT, never while holding the booking lock.
        this.logger.warn(`CASH_SUBSIDY_COMMITTED bookingId=${result.earning.bookingId} net=${Number(result.earning.netAmount)}`);
        if (result.tripStatus === TripStatus.COMPLETED) {
          await this.notifyDriverBookingEarningAvailable(result.earning);
        }
      }
      return result.earning;
    }
    return this.recordCompletedBookingEarningUsingRepository(booking);
  }

  /**
   * Record the driver's receivable in an existing transaction. Booking
   * payment code uses this variant so passenger debit and driver credit are
   * committed or rolled back together.
   */
  async recordCompletedBookingEarningWithManager(
    manager: EntityManager,
    booking: Booking,
  ): Promise<DriverEarning | null> {
    if (!this.canRecordDriverEarning(booking)) {
      return null;
    }

    const existing = await manager.findOne(DriverEarning, {
      where: { bookingId: booking.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (existing) {
      if (existing.paymentMode === TripPaymentMode.CASH && booking.paymentMode !== TripPaymentMode.CASH) {
        return upgradePaidCashSubsidy(manager, existing, booking, this.buildEarningData(booking));
      }
      this.assertEarningMatchesBooking(existing, booking);
      return existing;
    }

    const earningData = this.buildEarningData(booking);
    if (!earningData) {
      return null;
    }

    const earning = manager.create(DriverEarning, earningData);
    const saved = await manager.save(earning);
    this.logRecordedEarning(saved);
    return saved;
  }

  private async recordCompletedBookingEarningUsingRepository(
    booking: Booking,
  ): Promise<DriverEarning | null> {
    if (!this.canRecordDriverEarning(booking)) {
      return null;
    }

    const existing = await this.earningRepository.findOne({
      where: { bookingId: booking.id },
    });
    if (existing) {
      // An electronic callback can follow a cash subsidy already credited at
      // arrival. Re-read authoritative state under the same lock as token pay.
      if (existing.paymentMode === TripPaymentMode.CASH && booking.paymentMode !== TripPaymentMode.CASH) {
        return this.dataSource.transaction(async manager => {
          const current = await manager.findOne(Booking, {
            where: { id: booking.id }, lock: { mode: 'pessimistic_write' },
          });
          if (!current) throw earningReconciliationRequired();
          const trip = await manager.findOne(Trip, { where: { id: current.tripId } });
          if (!trip) throw earningReconciliationRequired();
          current.trip = trip;
          return this.recordCompletedBookingEarningWithManager(manager, current);
        });
      }
      this.assertEarningMatchesBooking(existing, booking);
      return existing;
    }

    const earningData = this.buildEarningData(booking);
    if (!earningData) {
      return null;
    }

    const earning = this.earningRepository.create(earningData);
    const saved = await this.earningRepository.save(earning);
    this.logRecordedEarning(saved);
    if (booking.trip?.status === TripStatus.COMPLETED) {
      await this.notifyDriverBookingEarningAvailable(saved);
    }
    return saved;
  }

  private async notifyDriverBookingEarningAvailable(
    earning: DriverEarning,
  ): Promise<void> {
    try {
      const persisted = await this.earningRepository.findOne({ where: { id: earning.id } });
      const netAmount = spendableEarning(persisted ?? earning);
      const creditPending = (persisted ?? earning).proCreditPending === true;
      await this.notificationService.sendNotificationToUser(
        earning.driverId,
        creditPending ? 'Règlement du trajet confirmé' : 'Gain du trajet disponible',
        creditPending
          ? 'Votre règlement est confirmé. Le montant disponible sera affiché après traitement de vos engagements Zwanga Pro.'
          : `${this.formatMoney(netAmount)} ${earning.currency} sont maintenant disponibles dans vos gains.`,
        {
          type: 'driver_booking_earning_confirmed',
          role: 'driver',
          driverId: earning.driverId,
          tripId: earning.tripId,
          bookingId: earning.bookingId,
          amount: netAmount,
          creditPending,
          currency: earning.currency,
        },
      );
    } catch (error) {
      this.logger.error(
        `DRIVER_EARNING_NOTIFICATION_FAILED earningId=${earning.id} reason=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private buildEarningData(
    booking: Booking,
  ): Omit<DriverEarning, 'id' | 'createdAt' | 'updatedAt'> | null {
    const grossAmount = this.resolveDriverEarningGrossAmount(booking);
    if (grossAmount <= 0) {
      return null;
    }

    const commissionRate = this.resolveDriverEarningCommissionRate(booking);
    const commissionAmount = this.bookingCommission(booking, grossAmount, commissionRate);
    const netAmount = this.roundMoney(grossAmount - commissionAmount);

    if (!booking.trip?.driverId) {
      throw new BadRequestException(
        `Conducteur introuvable pour la réservation ${booking.id}`,
      );
    }

    return {
      bookingId: booking.id,
      tripId: booking.tripId,
      driverId: booking.trip.driverId,
      passengerId: booking.passengerId,
      paymentMode: booking.paymentMode,
      grossAmount,
      commissionRate,
      commissionAmount,
      netAmount,
      currency: booking.paymentCurrency || this.getCurrency(),
      status: DriverEarningStatus.AVAILABLE,
      availableAt: new Date(),
      paidAt: null,
    };
  }

  private assertEarningMatchesBooking(
    earning: DriverEarning,
    booking: Booking,
  ): void {
    const expectedEarning = this.buildEarningData(booking);
    if (!expectedEarning) {
      throw new BadRequestException(
        `Aucun gain conducteur attendu pour la réservation ${booking.id}`,
      );
    }

    if (booking.cashCommissionPolicyVersion === 0 && !booking.mixedPaymentAt) {
      // Historical ledger entries keep their recorded rate, even if an old
      // environment override differed from today's fixed 5% policy.
      const historicalRate = Number(earning.commissionRate);
      if (Number.isFinite(historicalRate) && historicalRate >= 0 && historicalRate < 1) {
        expectedEarning.commissionRate = historicalRate;
        expectedEarning.commissionAmount = this.roundMoney(expectedEarning.grossAmount * historicalRate);
        expectedEarning.netAmount = this.roundMoney(expectedEarning.grossAmount - expectedEarning.commissionAmount);
      }
    }

    const expectedDriverId = booking.trip?.driverId;
    if (
      this.roundMoney(Number(earning.grossAmount)) !==
        this.roundMoney(Number(expectedEarning.grossAmount)) ||
      this.roundMoney(Number(earning.commissionRate)) !==
        this.roundMoney(Number(expectedEarning.commissionRate)) ||
      this.roundMoney(Number(earning.commissionAmount)) !==
        this.roundMoney(Number(expectedEarning.commissionAmount)) ||
      this.roundMoney(Number(earning.netAmount)) !==
        this.roundMoney(Number(expectedEarning.netAmount)) ||
      earning.tripId !== booking.tripId ||
      earning.passengerId !== booking.passengerId ||
      (expectedDriverId && earning.driverId !== expectedDriverId)
    ) {
      this.logger.error('DRIVER_EARNING_RECONCILIATION_REQUIRED');
      throw earningReconciliationRequired();
    }
  }

  private logRecordedEarning(earning: DriverEarning): void {
    this.logger.log(
      `DRIVER_EARNING_COMMITTED bookingId=${earning.bookingId} gross=${Number(earning.grossAmount)} commission=${Number(earning.commissionAmount)} net=${Number(earning.netAmount)}`,
    );
  }

  private canRecordDriverEarning(booking: Booking): boolean {
    if (
      [TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS].includes(
        booking.paymentMode,
      )
    ) {
      if (booking.paymentStatus !== BookingPaymentStatus.SUCCEEDED) {
        this.logger.warn(
          `Driver earning skipped for booking ${booking.id}: booking is not paid`,
        );
        return false;
      }
      return true;
    }

    if (booking.paymentMode === TripPaymentMode.CASH) {
      return this.resolveBookingSubsidyAmount(booking) + Number(booking.mixedTokenAmount ?? 0) > 0;
    }

    return false;
  }

  private resolveDriverEarningGrossAmount(booking: Booking): number {
    if (booking.paymentMode === TripPaymentMode.CASH) {
      return this.roundMoney(this.resolveBookingSubsidyAmount(booking) + Number(booking.mixedTokenAmount ?? 0));
    }

    const persistedGrossAmount = Number(booking.grossPaymentAmount);
    if (
      booking.grossPaymentAmount !== null &&
      booking.grossPaymentAmount !== undefined &&
      Number.isFinite(persistedGrossAmount) &&
      persistedGrossAmount > 0
    ) {
      return this.roundMoney(persistedGrossAmount);
    }

    return this.normalizeAmount(Number(booking.paymentAmount ?? 0));
  }

  private resolveDriverEarningCommissionRate(booking: Booking): number {
    return booking.paymentMode === TripPaymentMode.CASH && !Number(booking.mixedTokenAmount)
      ? 0
      : this.getCommissionRate();
  }

  private bookingCommission(booking: Booking, grossAmount: number, rate: number): number {
    if (booking.paymentMode === TripPaymentMode.CASH && Number(booking.mixedTokenAmount) > 0)
      return this.roundMoney(Number(booking.mixedTokenAmount) * rate);
    // New bookings charge the PASSENGER payment, not Zwanga's subsidy, regardless
    // of payment mode. Keep historical snapshots reconcilable without repricing.
    const base = booking.cashCommissionPolicyVersion >= 1
      ? Math.max(0, Math.min(grossAmount, Number(booking.paymentAmount ?? grossAmount)))
      : grossAmount;
    return this.roundMoney(base * rate);
  }

  async requestPayout(
    driverId: string,
    dto: RequestDriverPayoutDto,
  ): Promise<DriverPayoutResponse> {
    const amount = this.normalizeAmount(dto.amount);
    if (amount < this.getMinimumPayoutAmount()) {
      throw new BadRequestException(
        `Le retrait minimum est de ${this.getMinimumPayoutAmount()} ${this.getCurrency()}`,
      );
    }

    const payout = await this.reservePayout(
      driverId,
      amount,
      dto.phone,
      dto.idempotencyKey?.trim() || randomUUID(),
    );

    return this.submitReservedPayout(payout);
  }

  /** Internal admin workflow; amount/recipient/currency come from the original withdrawal. */
  async retryResolvedPayout(source: DriverPayout, context: PayoutRetryContext) {
    if (source.currency !== this.getCurrency())
      throw new BadRequestException('La devise historique nécessite un rapprochement avant relance.');
    const payout = await this.reservePayout(source.driverId, Number(source.amount), source.phone, randomUUID(), context);
    return this.submitReservedPayout(payout);
  }

  private async submitReservedPayout(payout: DriverPayout): Promise<DriverPayoutResponse> {
    const driverId = payout.driverId;
    const amount = Number(payout.amount);

    if (
      [
        DriverPayoutStatus.SUCCEEDED,
        DriverPayoutStatus.FAILED,
        DriverPayoutStatus.CANCELLED,
      ].includes(payout.status)
    ) {
      return this.formatPayoutForClient(payout);
    }

    const existingPayment =
      payout.paymentTransaction ??
      (await this.paymentsService.findLatestTransactionForRelatedEntity(
        this.PAYOUT_RELATED_ENTITY_TYPE,
        payout.id,
        driverId,
      ));

    if (existingPayment) {
      return this.applyPaymentToPayout(existingPayment, driverId);
    }

    // Recheck even an old idempotent reservation before any new provider transfer.
    await assertNoSubsidyPayoutHold(this.dataSource.manager, driverId);
    try {
      const payment = await this.paymentsService.initiatePayout({
        userId: driverId,
        purpose: PaymentPurpose.DRIVER_PAYOUT,
        relatedEntityType: this.PAYOUT_RELATED_ENTITY_TYPE,
        relatedEntityId: payout.id,
        phone: payout.phone,
        amount,
        currency: payout.currency,
        description: `Paiement chauffeur Zwanga ${payout.id}`,
        callbackUrl: this.getPayoutFlexPayCallbackUrl(),
        referencePrefix: 'DRV',
      });

      const savedPayout = await this.applyPaymentToPayout(payment, driverId);
      this.logDriverPayoutResponse(
        'Driver payout initialized',
        savedPayout,
        payment,
      );
      return savedPayout;
    } catch (error) {
      const payment =
        await this.paymentsService.findLatestTransactionForRelatedEntity(
          this.PAYOUT_RELATED_ENTITY_TYPE,
          payout.id,
          driverId,
        );
      if (payment) {
        const reconciled = await this.applyPaymentToPayout(payment, driverId);
        if (
          [DriverPayoutStatus.PENDING, DriverPayoutStatus.INITIATED].includes(
            reconciled.status,
          )
        ) {
          return reconciled;
        }
      } else {
        await this.markUnsentPayoutFailed(
          payout.id,
          error instanceof Error ? error.message : String(error),
        );
      }
      throw error;
    }
  }

  async handlePayoutCallback(
    dto: FlexPayCallbackDto,
  ): Promise<DriverPayoutResponse> {
    const payment = await this.paymentsService.handleFlexPayCallback(dto);
    const payout = await this.applyPaymentToPayout(payment);
    this.logDriverPayoutResponse(
      'Driver payout callback applied',
      payout,
      payment,
    );
    return payout;
  }

  async checkPayoutStatus(
    driverId: string,
    orderNumber: string,
  ): Promise<DriverPayoutResponse> {
    const payment = await this.paymentsService.checkPaymentStatus(
      orderNumber,
      driverId,
    );
    const payout = await this.applyPaymentToPayout(payment, driverId);
    this.logDriverPayoutResponse('Driver payout status check', payout, payment);
    return payout;
  }

  async applyPaymentToPayout(
    payment: PaymentTransaction,
    driverId?: string,
  ): Promise<DriverPayoutResponse> {
    if (
      payment.purpose !== String(PaymentPurpose.DRIVER_PAYOUT) ||
      payment.relatedEntityType !== this.PAYOUT_RELATED_ENTITY_TYPE
    ) {
      throw new BadRequestException(
        'Cette transaction ne correspond pas à un paiement chauffeur',
      );
    }

    const payout = await this.dataSource.transaction(async (manager) => {
      // Same lock order as reservation and support resolution. No HTTP under locks.
      await manager.findOne(User, {
        where: { id: payment.userId! }, select: { id: true }, lock: { mode: 'pessimistic_write' },
      });
      const foundPayout = await manager.findOne(DriverPayout, {
        where: [
          ...(payment.relatedEntityId
            ? [
                {
                  id: payment.relatedEntityId,
                  ...(driverId ? { driverId } : {}),
                },
              ]
            : []),
          {
            paymentTransactionId: payment.id,
            ...(driverId ? { driverId } : {}),
          },
        ],
        lock: { mode: 'pessimistic_write' },
      });
      if (!foundPayout) {
        throw new NotFoundException('Paiement chauffeur introuvable');
      }

      // A callback/check may have completed while this caller waited for the lock.
      const currentPayment = await manager.findOne(PaymentTransaction, {
        where: { id: payment.id }, lock: { mode: 'pessimistic_write' },
      });
      if (!currentPayment || currentPayment.userId !== foundPayout.driverId ||
          currentPayment.relatedEntityId !== foundPayout.id ||
          currentPayment.relatedEntityType !== this.PAYOUT_RELATED_ENTITY_TYPE ||
          currentPayment.purpose !== PaymentPurpose.DRIVER_PAYOUT ||
          Number(currentPayment.amount) !== Number(foundPayout.amount) ||
          currentPayment.currency !== foundPayout.currency ||
          (foundPayout.paymentTransactionId && foundPayout.paymentTransactionId !== currentPayment.id)) {
        throw new BadRequestException('Transaction de retrait incohérente');
      }
      payment = currentPayment;

      if (foundPayout.fundsReleasedAt && payment.status !== PaymentStatus.SUCCEEDED) {
        // Local resolution is final even if a delayed check still says pending.
        return foundPayout;
      }
      if (payment.status === PaymentStatus.SUCCEEDED &&
          (foundPayout.fundsReleasedAt || [DriverPayoutStatus.FAILED, DriverPayoutStatus.CANCELLED].includes(foundPayout.status)) &&
          foundPayout.status !== DriverPayoutStatus.SUCCEEDED) {
        foundPayout.recoveryBlocked = true;
        foundPayout.reviewRequestedAt = new Date();
        foundPayout.reviewResolvedAt = null;
        await manager.save(DriverPayoutEvent, manager.create(DriverPayoutEvent, {
          payoutId: foundPayout.id, actorId: null, action: 'late_success',
          reason: 'Succès confirmé après libération du montant : rapprochement requis',
          evidenceReference: payment.reference, details: { paymentId: payment.id },
        }));
        this.logger.error(`DRIVER_PAYOUT_LATE_SUCCESS_REVIEW payoutId=${foundPayout.id}`);
      }

      if (
        foundPayout.status === DriverPayoutStatus.SUCCEEDED &&
        payment.status !== PaymentStatus.SUCCEEDED
      ) {
        return foundPayout;
      }

      foundPayout.paymentTransactionId = payment.id;
      foundPayout.status = this.mapPaymentStatus(payment.status);
      foundPayout.failureReason = [
        PaymentStatus.FAILED,
        PaymentStatus.CANCELLED,
      ].includes(payment.status)
        ? payment.providerMessage
        : null;
      foundPayout.processedAt =
        payment.status === PaymentStatus.SUCCEEDED
          ? (payment.paidAt ?? new Date())
          : [PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(
                payment.status,
              )
            ? (foundPayout.processedAt ?? new Date())
            : null;
      if ([PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status)) {
        foundPayout.fundsReleasedAt ??= new Date();
      }
      if ([PaymentStatus.SUCCEEDED, PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(payment.status) &&
          !foundPayout.recoveryBlocked && foundPayout.reviewRequestedAt) {
        foundPayout.reviewResolvedAt ??= new Date();
      }

      return manager.save(foundPayout);
    });

    return this.formatPayoutForClient(payout, payment);
  }

  @Cron('*/5 * * * *', { waitForCompletion: true })
  async scheduleReconcilePendingPayouts() {
    await runScheduledTask(this.dataSource, 'driver-payouts', 300, () => this.reconcilePendingPayouts());
  }

  async reconcilePendingPayouts(): Promise<void> {
    if (this.payoutReconciliationRunning) {
      return;
    }

    this.payoutReconciliationRunning = true;
    try {
      const payouts = await this.payoutRepository.find({
        where: {
          status: In([
            DriverPayoutStatus.PENDING,
            DriverPayoutStatus.INITIATED,
          ]),
        },
        relations: ['paymentTransaction'],
        order: { lastReconciledAt: { direction: 'ASC', nulls: 'FIRST' }, createdAt: 'ASC' },
        take: 50,
      });

      for (const payout of payouts) {
        try {
          const payment =
            payout.paymentTransaction ??
            (await this.paymentsService.findLatestTransactionForRelatedEntity(
              this.PAYOUT_RELATED_ENTITY_TYPE,
              payout.id,
              payout.driverId,
            ));
          if (!payment) {
            const requestedAt = payout.requestedAt ?? payout.createdAt;
            if (
              requestedAt &&
              Date.now() - new Date(requestedAt).getTime() >=
                this.ORPHAN_PAYOUT_GRACE_MS
            ) {
              await this.markUnsentPayoutFailed(
                payout.id,
                'Aucune transaction FlexPay créée après réservation du retrait',
              );
            }
            continue;
          }
          if (!payment.orderNumber) {
            await this.applyPaymentToPayout(payment, payout.driverId);
            continue;
          }
          const checkedPayment = await this.paymentsService.checkPaymentStatus(
            payment.orderNumber,
            payout.driverId,
          );
          await this.applyPaymentToPayout(checkedPayment, payout.driverId);
        } catch (error) {
          this.logger.error(
            `DRIVER_PAYOUT_RECONCILIATION_FAILED payoutId=${payout.id} reason=${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        } finally {
          // Rotate even errors/order-less rows; old incidents cannot monopolize the batch.
          await this.payoutRepository.update(payout.id, { lastReconciledAt: new Date() });
        }
      }
    } finally {
      this.payoutReconciliationRunning = false;
    }
  }

  private async reservePayout(
    driverId: string,
    amount: number,
    requestedPhone: string | undefined,
    idempotencyKey: string,
    retry?: PayoutRetryContext,
  ): Promise<DriverPayout> {
    return this.dataSource.transaction(async (manager) => {
      // Le verrou du compte conducteur serialise tous ses retraits. Deux cles
      // differentes envoyees simultanement ne peuvent donc pas depenser le
      // meme solde disponible.
      const driver = await manager.findOne(User, {
        where: { id: driverId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!driver) {
        throw new NotFoundException('Chauffeur introuvable');
      }

      let retrySource: DriverPayout | undefined;
      if (retry) {
        if (!driver.isActive || [UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(driver.status))
          throw new BadRequestException('Ce compte ne peut pas recevoir une relance de retrait.');
        const previous = await manager.findOneBy(PayoutRetry, { kind: retry.kind, sourceId: retry.sourceId });
        if (previous) return manager.findOneByOrFail(DriverPayout, { id: previous.replacementId, driverId });
        retrySource = await validatePayoutRetrySource(manager, retry) as DriverPayout;
        if (retry.kind !== 'driver_payout' || retrySource.driverId !== driverId ||
            Number(retrySource.amount) !== amount || retrySource.phone !== requestedPhone)
          throw new ConflictException('Les paramètres du retrait ont changé.');
      }

      const rawPhone = requestedPhone?.trim() || driver.phone?.trim();
      if (!rawPhone) {
        throw new BadRequestException(
          'Un numéro Mobile Money est requis pour le paiement chauffeur',
        );
      }
      const phone = normalizePayoutPhone(rawPhone);

      const existing = await manager.findOne(DriverPayout, {
        where: { driverId, idempotencyKey },
        relations: ['paymentTransaction'],
      });
      if (existing) {
        this.assertIdempotentPayoutMatches(existing, amount, phone);
        return existing;
      }

      if (await manager.exists(DriverPayout, { where: [
        { driverId, recoveryBlocked: true },
        // Close the gap between provider success persistence and business settlement.
        { driverId, fundsReleasedAt: Not(IsNull()), status: Not(DriverPayoutStatus.SUCCEEDED),
          paymentTransaction: { status: PaymentStatus.SUCCEEDED } },
      ] })) {
        throw new ConflictException({ code: 'PAYOUT_RECOVERY_BLOCKED',
          message: 'Un versement nécessite un rapprochement par l’assistance avant tout nouveau retrait.' });
      }

      const kycApproved = await hasCurrentApprovedIdentity(manager.getRepository(KycDocument), driverId);
      if (!kycApproved) {
        throw new BadRequestException(
          'Votre identité doit être vérifiée avant le versement de vos gains',
        );
      }

      const availableBalance = await this.getAvailableBalanceWithManager(
        manager,
        driverId,
      );
      if (amount > availableBalance) {
        throw new BadRequestException(
          'Solde chauffeur insuffisant pour ce retrait',
        );
      }

      const payout = manager.create(DriverPayout, {
        driverId,
        idempotencyKey,
        amount,
        currency: retrySource?.currency ?? this.getCurrency(),
        phone,
        status: DriverPayoutStatus.PENDING,
        paymentTransactionId: null,
        requestedAt: new Date(),
        processedAt: null,
        failureReason: null,
      });
      const saved = await manager.save(payout);
      if (retry) await recordPayoutRetry(manager, retry, saved.id);
      return saved;
    });
  }

  private assertIdempotentPayoutMatches(
    payout: DriverPayout,
    amount: number,
    phone: string,
  ): void {
    if (
      this.roundMoney(Number(payout.amount)) !== amount ||
      normalizePayoutPhone(payout.phone) !== normalizePayoutPhone(phone)
    ) {
      throw new BadRequestException(
        "La clé d'idempotence a déjà été utilisée pour un autre retrait",
      );
    }
  }

  private async markUnsentPayoutFailed(
    payoutId: string,
    reason: string,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const payout = await manager.findOne(DriverPayout, {
        where: { id: payoutId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payout || payout.status !== DriverPayoutStatus.PENDING) {
        return;
      }
      const payment = await manager.findOne(PaymentTransaction, {
        where: {
          relatedEntityType: this.PAYOUT_RELATED_ENTITY_TYPE,
          relatedEntityId: payout.id,
          userId: payout.driverId,
        },
        order: { createdAt: 'DESC' },
      });
      if (payment) {
        return;
      }
      payout.status = DriverPayoutStatus.FAILED;
      payout.fundsReleasedAt = new Date();
      if (payout.reviewRequestedAt) payout.reviewResolvedAt = new Date();
      payout.failureReason = reason.slice(0, 500);
      payout.processedAt = new Date();
      await manager.save(payout);
    });
  }

  formatPayoutForClient(
    payout: DriverPayout,
    payment: PaymentTransaction | null = payout.paymentTransaction ?? null,
  ): DriverPayoutResponse {
    const awaiting = [DriverPayoutStatus.PENDING, DriverPayoutStatus.INITIATED].includes(payout.status);
    const recovery = payoutRecoveryState(payout, payment,
      payoutReviewDelay(this.configService.get('DRIVER_PAYOUT_REVIEW_AFTER_MINUTES')));
    const requiresReview = recovery.requiresReview;
    const paymentMessage = payout.recoveryBlocked
      ? 'Un versement a été confirmé après libération du montant. L’assistance doit vérifier votre solde avant un nouveau retrait.'
      : payout.status === DriverPayoutStatus.SUCCEEDED
      ? 'Zwanga a versé vos gains sur votre compte Mobile Money.'
      : payout.status === DriverPayoutStatus.CANCELLED
        ? 'Le versement a été annulé. Le montant est à nouveau disponible dans vos revenus.'
        : awaiting ? (requiresReview ? PAYOUT_MESSAGES.review : PAYOUT_MESSAGES.pending)
          : getPayoutFailureMessage(payment?.providerMessage ?? payout.failureReason);
    return {
      ...payout,
      amount: Number(payout.amount),
      paymentTransaction: payment ? toClientPayment(payment) : null,
      orderNumber: payment?.orderNumber ?? null,
      paymentMessage,
      failureReason: payout.failureReason ? getPayoutFailureMessage(payout.failureReason) : null,
      reference: payment?.reference ?? null,
      ...recovery,
    };
  }

  private logDriverPayoutResponse(
    step: string,
    payout: Omit<DriverPayout, 'paymentTransaction'>,
    payment: PaymentTransaction | null,
  ): void {
    this.logger.warn(
      `${step}: response=${this.paymentsService.formatLogPayload({
        payoutId: payout.id,
        driverId: payout.driverId,
        amount: Number(payout.amount ?? 0),
        currency: payout.currency,
        phone: payout.phone,
        payoutStatus: payout.status,
        failureReason: payout.failureReason,
        payment: this.paymentsService.formatPaymentLogResponse(payment),
      })}`,
    );
  }

  private async getAvailableBalance(driverId: string): Promise<number> {
    if (await hasSubsidyPayoutHold(this.dataSource.manager, driverId)) return 0;
    if (await this.payoutRepository.exists({ where: { driverId, recoveryBlocked: true } })) return 0;
    const earnings = await this.sumEarnings(driverId, [
      DriverEarningStatus.AVAILABLE,
    ]);
    const lockedPayouts = await this.sumPayouts(driverId, [
      DriverPayoutStatus.PENDING,
      DriverPayoutStatus.INITIATED,
      DriverPayoutStatus.SUCCEEDED,
    ]);

    return this.roundMoney(Math.max(0, earnings - lockedPayouts));
  }

  private async getAvailableBalanceWithManager(
    manager: EntityManager,
    driverId: string,
  ): Promise<number> {
    await assertNoSubsidyPayoutHold(manager, driverId);
    const earningResult = await manager
      .createQueryBuilder(DriverEarning, 'earning')
      .select(WITHDRAWABLE_EARNINGS_SUM_SQL, 'sum')
      .where('earning.driverId = :driverId', { driverId })
      .andWhere('earning.status = :status', {
        status: DriverEarningStatus.AVAILABLE,
      })
      .getRawOne<{ sum: string }>();
    const payoutResult = await manager
      .createQueryBuilder(DriverPayout, 'payout')
      .select('COALESCE(SUM(payout.amount), 0)', 'sum')
      .where('payout.driverId = :driverId', { driverId })
      .andWhere('payout.status IN (:...statuses)', {
        statuses: [
          DriverPayoutStatus.PENDING,
          DriverPayoutStatus.INITIATED,
          DriverPayoutStatus.SUCCEEDED,
        ],
      })
      .getRawOne<{ sum: string }>();

    const available =
      Number(earningResult?.sum ?? 0) - Number(payoutResult?.sum ?? 0);
    return this.roundMoney(Math.max(0, available));
  }

  private async sumEarnings(
    driverId: string,
    statuses: DriverEarningStatus[],
  ): Promise<number> {
    const result = await this.earningRepository
      .createQueryBuilder('earning')
      .select(WITHDRAWABLE_EARNINGS_SUM_SQL, 'sum')
      .where('earning.driverId = :driverId', { driverId })
      .andWhere('earning.status IN (:...statuses)', { statuses })
      .getRawOne<{ sum: string }>();

    return this.roundMoney(Number(result?.sum ?? 0));
  }

  private async sumPayouts(
    driverId: string,
    statuses: DriverPayoutStatus[],
  ): Promise<number> {
    const result = await this.payoutRepository
      .createQueryBuilder('payout')
      .select('COALESCE(SUM(payout.amount), 0)', 'sum')
      .where('payout.driverId = :driverId', { driverId })
      .andWhere('payout.status IN (:...statuses)', { statuses })
      .getRawOne<{ sum: string }>();

    return this.roundMoney(Number(result?.sum ?? 0));
  }

  private mapPaymentStatus(status: PaymentStatus): DriverPayoutStatus {
    switch (status) {
      case PaymentStatus.SUCCEEDED:
        return DriverPayoutStatus.SUCCEEDED;
      case PaymentStatus.FAILED:
        return DriverPayoutStatus.FAILED;
      case PaymentStatus.CANCELLED:
        return DriverPayoutStatus.CANCELLED;
      case PaymentStatus.INITIATED:
        return DriverPayoutStatus.INITIATED;
      case PaymentStatus.PENDING:
      default:
        return DriverPayoutStatus.PENDING;
    }
  }

  private getCommissionRate(): number {
    return DRIVER_FINANCE.commissionRate;
  }

  private getCurrency(): string {
    return (
      this.configService.get<string>('TRIP_PAYMENT_CURRENCY')?.trim() ||
      this.DEFAULT_CURRENCY
    ).toUpperCase();
  }

  private getMinimumPayoutAmount(): number {
    const configured = Number(
      this.configService.get<string | number>('DRIVER_PAYOUT_MIN_AMOUNT_CDF'),
    );
    return Number.isFinite(configured) && configured > 0
      ? this.roundMoney(configured)
      : this.DEFAULT_MINIMUM_PAYOUT_AMOUNT;
  }

  private getPayoutFlexPayCallbackUrl(): string {
    const explicitUrl = this.configService
      .get<string>('FLEXPAY_DRIVER_PAYOUT_CALLBACK_URL')
      ?.trim();
    if (explicitUrl) {
      return explicitUrl;
    }

    const configuredBaseUrl =
      this.configService.get<string>('FLEXPAY_CALLBACK_BASE_URL')?.trim() ||
      this.configService.get<string>('PUBLIC_API_BASE_URL')?.trim();

    if (configuredBaseUrl) {
      return this.joinUrl(
        configuredBaseUrl,
        'driver-settlements/payouts/flexpay/callback',
      );
    }

    const port = this.configService.get<string | number>('PORT') || 5200;
    const configuredHost =
      this.configService.get<string>('HOST')?.trim() || 'localhost';
    const host = configuredHost === '0.0.0.0' ? 'localhost' : configuredHost;
    const apiPrefix =
      this.configService.get<string>('API_PREFIX')?.trim() || 'api/v1';

    return this.joinUrl(
      `http://${host}:${port}`,
      apiPrefix,
      'driver-settlements/payouts/flexpay/callback',
    );
  }

  private normalizeAmount(value: number): number {
    const amount = this.roundMoney(Number(value));
    if (!Number.isFinite(amount) || amount < 0) {
      throw new BadRequestException('Le montant est invalide');
    }
    return amount;
  }

  private roundMoney(value: number): number {
    return Math.round(Number(value) * 100) / 100;
  }

  private joinUrl(...parts: string[]): string {
    return parts
      .map((part, index) =>
        index === 0 ? part.replace(/\/+$/, '') : part.replace(/^\/+|\/+$/g, ''),
      )
      .filter(Boolean)
      .join('/');
  }
}
