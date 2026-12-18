import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { walletTransferId } from './transfer-idempotency';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  In,
  Repository,
} from 'typeorm';
import {
  PaymentMethod,
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { FlexPayCallbackDto } from '../payments/dto/payment.dto';
import { PaymentsService } from '../payments/payments.service';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import {
  WalletAccount,
  WalletAccountType,
} from './entities/wallet-account.entity';
import {
  WalletLedgerEntry,
  WalletLedgerEntryType,
} from './entities/wallet-ledger-entry.entity';
import {
  InitiateWalletTopUpDto,
  TransferWalletPointsDto,
} from './dto/wallet.dto';
import { User } from '../users/entities/user.entity';
import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';
import { applyTokenMovement, refundablePurchasedTokens } from './wallet-origin';
import { hasVerifiedWalletTopUpProof } from '../payments/wallet-topup-proof';
import { RecoverTopUpDto } from './dto/recover-topup.dto';
import { loadWalletLedgerPage } from './wallet-ledger-page';
import type { HistoryPageDto } from '../common/pagination/history-page';
import { TOKEN_WITHDRAWAL_DISABLED } from '../payments/token-withdrawal.policy';
import { TOKEN_VALUE_CDF } from './token-value.policy';
import { optionalLegacyPage, LegacyPageQuery } from '../common/legacy-page';

export interface WalletSummary {
  account: WalletAccount;
  recentEntries: WalletLedgerEntry[];
  withdrawal: {
    enabled: boolean;
    currency: string;
    moneyPerToken: number;
    minimumTokens: number;
    availableMoney: number;
    nonWithdrawableTokens: number;
    blocked: boolean;
    disabledReason?: { code: string; message: string };
  };
}

export interface WalletPaymentResponse {
  account: WalletAccount;
  payment: {
    transactionId: string | null;
    method: PaymentMethod | null;
    reference: string | null;
    orderNumber: string | null;
    status: PaymentStatus | null;
    statusCode: string | null;
    message: string | null;
    paymentUrl: string | null;
    amount: number;
    currency: string;
  };
}

export interface WalletTransferResponse {
  transferId: string;
  amount: number;
  currency: string;
  senderAccount: WalletAccount;
  recipientAccount: WalletAccount;
  senderEntry: WalletLedgerEntry;
  recipientEntry: WalletLedgerEntry;
  recipient: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    email: string | null;
  };
}

@Injectable()
export class WalletService implements OnModuleInit {
  private readonly logger = new Logger(WalletService.name);
  private readonly TOP_UP_RELATED_ENTITY_TYPE = 'wallet_top_up';
  private readonly BOOKING_RELATED_ENTITY_TYPE = 'booking';
  private readonly SUBSCRIPTION_RELATED_ENTITY_TYPE = 'subscription';
  private readonly TRANSFER_RELATED_ENTITY_TYPE = 'wallet_transfer';
  private readonly DEFAULT_POINTS_CURRENCY = 'PTS';
  private readonly DEFAULT_LOYALTY_RATE = 0.01;
  private readonly DEFAULT_LOYALTY_POINTS_PER_KM = 0.5;
  private readonly DEFAULT_LOYALTY_MIN_REWARD = 1;
  private readonly TRIP_LOYALTY_BASE_REWARD = 1;
  private readonly SUBSCRIPTION_PAYMENT_REWARD_TOKENS = 25;

  constructor(
    @InjectRepository(WalletAccount)
    private readonly accountRepository: Repository<WalletAccount>,
    @InjectRepository(WalletLedgerEntry)
    private readonly ledgerRepository: Repository<WalletLedgerEntry>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly dataSource: DataSource,
    private readonly configService: ConfigService,
    private readonly paymentsService: PaymentsService,
  ) {}

  onModuleInit() {
    this.paymentsService.registerSettlement?.(
      PaymentPurpose.WALLET_TOP_UP,
      async (payment) => {
        await this.applyTopUpPayment(payment);
      },
    );
  }

  async getSummary(userId: string): Promise<WalletSummary> {
    const account = await this.getOrCreateAccount(userId);
    const recentEntries = await this.ledgerRepository.find({
      where: { userId, accountType: WalletAccountType.POINTS },
      order: { createdAt: 'DESC' },
      take: 30,
    });

    const currency = this.getPointValueCurrency();
    return {
      account,
      recentEntries,
      withdrawal: {
        enabled: false,
        currency,
        moneyPerToken: this.convertPointsToMoney(1, currency),
        minimumTokens: 1,
        availableMoney: 0,
        nonWithdrawableTokens: this.roundMoney(Number(account.balance)),
        blocked: true,
        disabledReason: TOKEN_WITHDRAWAL_DISABLED,
      },
    };
  }

  async getLedger(userId: string, options: LegacyPageQuery = {}): Promise<WalletLedgerEntry[]> {
    return this.ledgerRepository.find({
      where: { userId, accountType: WalletAccountType.POINTS },
      order: { createdAt: 'DESC', id: 'DESC' },
      ...optionalLegacyPage(options),
    });
  }

  getLedgerPage(userId: string, options: HistoryPageDto) {
    return loadWalletLedgerPage(this.ledgerRepository, userId, options);
  }

  async applyAdminAdjustment(
    adminId: string,
    userId: string,
    requestedAmount: number,
    requestedReason: string,
    requestId: string,
  ): Promise<WalletAccount> {
    if (!adminId) assertActiveSuperAdmin(null);
    if (!userId || adminId.toLowerCase() === userId.toLowerCase()) {
      throw new ForbiddenException('Vous ne pouvez pas ajuster votre propre portefeuille.');
    }
    const amount = this.roundMoney(Number(requestedAmount));
    const reason = requestedReason.trim();

    if (
      !Number.isFinite(amount) ||
      amount !== Number(requestedAmount) ||
      amount === 0 ||
      Math.abs(amount) > 1_000_000
    ) {
      throw new BadRequestException(
        "Le montant de l'ajustement doit être différent de zéro",
      );
    }
    if (reason.length < 10 || reason.length > 500) {
      throw new BadRequestException(
        "Le motif de l'ajustement doit contenir entre 10 et 500 caractères",
      );
    }

    const [admin, targetUser] = await Promise.all([
      this.userRepository.findOne({ where: { id: adminId } }),
      this.userRepository.findOne({ where: { id: userId } }),
    ]);
    assertActiveSuperAdmin(admin);
    if (!targetUser) {
      throw new NotFoundException('Utilisateur introuvable');
    }
    if (admin!.id === targetUser.id) {
      throw new ForbiddenException('Vous ne pouvez pas ajuster votre propre portefeuille.');
    }

    return this.dataSource.transaction(async (manager) => {
      // Lock the user even when the wallet has not been created yet.
      // The same order is used by loyalty credits and purchased-token withdrawals.
      await manager.findOne(User, {
        where: { id: userId },
        select: { id: true },
        lock: { mode: 'pessimistic_write' },
      });
      const account = await this.getOrCreateAccountWithManager(manager, userId);

      const existingEntry = await manager.findOne(WalletLedgerEntry, {
        where: {
          type: WalletLedgerEntryType.ADMIN_ADJUSTMENT,
          relatedEntityType: 'admin_wallet_adjustment',
          relatedEntityId: requestId,
        },
      });
      if (existingEntry) {
        if (
          existingEntry.userId !== userId ||
          Number(existingEntry.amount) !== amount ||
          existingEntry.description !== `Ajustement par admin ${adminId}: ${reason}`
        ) {
          throw new BadRequestException(
            "L'identifiant de demande est déjà associé à un autre ajustement",
          );
        }
        return account;
      }

      const nextBalance = this.roundMoney(Number(account.balance) + amount);
      if (nextBalance < 0) {
        throw new BadRequestException('Solde de jetons insuffisant');
      }

      const withdrawableAmount = applyTokenMovement(
        account,
        amount,
        0,
        false,
        true,
      );
      await manager.save(account);
      await this.createLedgerEntryWithManager(manager, {
        account,
        userId,
        amount,
        balanceAfter: nextBalance,
        type: WalletLedgerEntryType.ADMIN_ADJUSTMENT,
        withdrawableAmount,
        relatedEntityType: 'admin_wallet_adjustment',
        relatedEntityId: requestId,
        description: `Ajustement par admin ${adminId}: ${reason}`,
      });

      this.logger.warn(
        `Admin wallet adjustment applied: requestId=${requestId}, adminId=${adminId}, userId=${userId}, amount=${amount}, balanceAfter=${nextBalance}`,
      );
      return account;
    });
  }

  async initiateTopUp(
    userId: string,
    dto: InitiateWalletTopUpDto,
  ): Promise<WalletPaymentResponse> {
    const pointsAmount = this.normalizePositiveAmount(dto.amount);
    const currency = this.getPointValueCurrency();
    const paymentAmount = this.convertPointsToMoney(pointsAmount, currency);

    const payment = await this.paymentsService.initiatePayment({
      userId,
      purpose: PaymentPurpose.WALLET_TOP_UP,
      idempotencyKey: dto.idempotencyKey,
      relatedEntityType: this.TOP_UP_RELATED_ENTITY_TYPE,
      relatedEntityId: userId,
      method: dto.method,
      phone: dto.phone,
      amount: paymentAmount,
      tokenQuantity: pointsAmount,
      currency,
      description: `Achat de ${pointsAmount} jetons Zwanga`,
      callbackUrl: this.getTopUpFlexPayCallbackUrl(),
      approveUrl: dto.approveUrl,
      cancelUrl: dto.cancelUrl,
      declineUrl: dto.declineUrl,
      referencePrefix: 'WAL',
      preferredProvider: dto.preferredProvider,
      pawaPayOperator: dto.pawaPayOperator,
      pawaPayOperatorConfirmed: dto.pawaPayOperatorConfirmed,
    });

    const account = await this.applyTopUpPayment(payment);
    const response = this.buildPaymentResponse(account, payment);
    this.logWalletPaymentResponse('Wallet topup initialized', response);
    return response;
  }

  async recoverTopUp(userId: string, dto: RecoverTopUpDto): Promise<WalletPaymentResponse> {
    const quantity = this.normalizePositiveAmount(dto.amount);
    const currency = this.getPointValueCurrency();
    const payment = await this.paymentsService.recoverWalletTopUp({
      userId, idempotencyKey: dto.idempotencyKey, tokenQuantity: quantity,
      amount: this.convertPointsToMoney(quantity, currency), currency,
      method: dto.method, phone: dto.phone, relatedEntityType: this.TOP_UP_RELATED_ENTITY_TYPE,
      description: `Achat de ${quantity} jetons Zwanga`,
    });
    return this.buildPaymentResponse(await this.applyTopUpPayment(payment), payment);
  }

  async handleTopUpCallback(
    dto: FlexPayCallbackDto,
  ): Promise<WalletPaymentResponse> {
    const payment = await this.paymentsService.handleFlexPayCallback(dto);
    const account = await this.applyTopUpPayment(payment);
    const response = this.buildPaymentResponse(account, payment);
    this.logWalletPaymentResponse('Wallet topup callback applied', response);
    return response;
  }

  async checkTopUpPaymentStatus(
    userId: string,
    orderNumber: string,
  ): Promise<WalletPaymentResponse> {
    const payment = await this.paymentsService.checkPaymentStatus(
      orderNumber,
      userId,
    );
    const account = await this.applyTopUpPayment(payment);
    const response = this.buildPaymentResponse(account, payment);
    this.logWalletPaymentResponse('Wallet topup status check', response);
    return response;
  }

  async payForBooking(
    booking: Booking,
    amount: number,
  ): Promise<WalletLedgerEntry | null> {
    return this.dataSource.transaction((manager) =>
      this.payForBookingWithManager(manager, booking, amount),
    );
  }

  /**
   * Debit a booking inside the caller's database transaction.
   *
   * The wallet row is locked before checking the booking ledger. This makes a
   * retry (REST, Socket.IO, cron or provider callback) idempotent and prevents
   * two concurrent requests from spending the same balance.
   */
  async payForBookingWithManager(
    manager: EntityManager,
    booking: Booking,
    amount: number,
  ): Promise<WalletLedgerEntry | null> {
    const pointsAmount = this.convertBookingMoneyToPoints(booking, amount);
    if (pointsAmount <= 0) {
      return null;
    }

    const account = await this.getOrCreateAccountWithManager(
      manager,
      booking.passengerId,
    );

    const existingRefund = await manager.findOne(WalletLedgerEntry, {
      where: {
        userId: booking.passengerId,
        type: WalletLedgerEntryType.BOOKING_REFUND,
        relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
        relatedEntityId: booking.id,
      },
      order: { createdAt: 'DESC' },
    });
    if (existingRefund) {
      throw new BadRequestException(
        'Cette réservation a déjà été remboursée en jetons',
      );
    }

    const existingEntry = await manager.findOne(WalletLedgerEntry, {
      where: {
        userId: booking.passengerId,
        type: WalletLedgerEntryType.BOOKING_PAYMENT,
        relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
        relatedEntityId: booking.id,
      },
      order: { createdAt: 'DESC' },
    });
    if (existingEntry) {
      const expectedDebit = this.roundMoney(-pointsAmount);
      if (this.roundMoney(Number(existingEntry.amount)) !== expectedDebit) {
        throw new BadRequestException(
          'Le montant déjà débité pour cette réservation est incohérent',
        );
      }
      return existingEntry;
    }

    const nextBalance = this.roundMoney(Number(account.balance) - pointsAmount);
    if (nextBalance < 0) {
      throw new BadRequestException('Solde de jetons insuffisant');
    }

    const withdrawableAmount = applyTokenMovement(account, -pointsAmount);
    await manager.save(account);

    const entry = await this.createLedgerEntryWithManager(manager, {
      account,
      userId: booking.passengerId,
      amount: -pointsAmount,
      balanceAfter: nextBalance,
      type: WalletLedgerEntryType.BOOKING_PAYMENT,
      withdrawableAmount,
      relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
      relatedEntityId: booking.id,
      description: `Paiement par jetons pour la réservation ${booking.id} (${amount} ${booking.paymentCurrency ?? this.getPointValueCurrency()})`,
    });

    this.logger.log(
      `TOKEN_BOOKING_DEBIT_COMMITTED bookingId=${booking.id} amountTokens=${pointsAmount}`,
    );
    return entry;
  }

  async refundBookingPayment(booking: Booking, manager?: EntityManager): Promise<boolean> {
    const paymentEntry = await this.findBookingEntry(
      booking.passengerId,
      booking.id,
      WalletLedgerEntryType.BOOKING_PAYMENT,
      manager,
    );
    if (!paymentEntry) {
      if (manager) throw new BadRequestException('Le débit en jetons de cette réservation doit être vérifié avant annulation.');
      return false;
    }

    const refundEntry = await this.findBookingEntry(
      booking.passengerId,
      booking.id,
      WalletLedgerEntryType.BOOKING_REFUND,
      manager,
    );
    if (refundEntry) {
      return false;
    }

    await this.changeBalance({
      userId: booking.passengerId,
      amount: Math.abs(Number(paymentEntry.amount)),
      type: WalletLedgerEntryType.BOOKING_REFUND,
      relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
      relatedEntityId: booking.id,
      description: `Remboursement en jetons pour la réservation ${booking.id}`,
    }, manager);
    return true;
  }

  async creditBookingFareAdjustment(
    booking: Booking,
    amount: number,
  ): Promise<WalletLedgerEntry | null> {
    // Return original tokens for a token debit; a monetary fare credit from
    // an electronic payment is converted at today's denomination instead.
    const pointsAmount =
      booking.paymentMode === TripPaymentMode.POINTS
        ? this.convertBookingMoneyToPoints(booking, amount)
        : this.convertMoneyToPoints(amount, booking.paymentCurrency);
    if (pointsAmount <= 0) {
      return null;
    }

    const existingEntry = await this.findBookingEntry(
      booking.passengerId,
      booking.id,
      WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT,
    );
    if (existingEntry) {
      return existingEntry;
    }

    return this.changeBalance({
      userId: booking.passengerId,
      amount: pointsAmount,
      type: WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT,
      relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
      relatedEntityId: booking.id,
      paymentTransactionId: booking.paymentTransactionId,
      description: `Ajustement du prix kilométrique pour la réservation ${booking.id} (${amount} ${booking.paymentCurrency ?? this.getPointValueCurrency()})`,
    });
  }

  async payForSubscription(
    subscription: { id: string; userId: string },
    amount: number,
    manager?: EntityManager,
  ): Promise<WalletLedgerEntry> {
    const normalizedAmount = this.normalizePositiveAmount(amount);

    const existingEntry = await (manager?.getRepository(WalletLedgerEntry) ?? this.ledgerRepository).findOne({
      where: {
        userId: subscription.userId,
        type: WalletLedgerEntryType.SUBSCRIPTION_PAYMENT,
        relatedEntityType: this.SUBSCRIPTION_RELATED_ENTITY_TYPE,
        relatedEntityId: subscription.id,
      },
      order: { createdAt: 'DESC' },
    });
    if (existingEntry) {
      if (Number(existingEntry.amount) !== -normalizedAmount)
        throw new BadRequestException('Le débit existant de cet abonnement doit être régularisé.');
      return existingEntry;
    }

    try {
      return await this.changeBalance({
        userId: subscription.userId,
        amount: -normalizedAmount,
        type: WalletLedgerEntryType.SUBSCRIPTION_PAYMENT,
        relatedEntityType: this.SUBSCRIPTION_RELATED_ENTITY_TYPE,
        relatedEntityId: subscription.id,
        description: `Paiement par jetons pour l’abonnement ${subscription.id}`,
      }, manager);
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new BadRequestException(
          'Solde de jetons insuffisant pour payer cet abonnement',
        );
      }
      throw error;
    }
  }

  async transferPoints(
    senderUserId: string,
    dto: TransferWalletPointsDto,
  ): Promise<WalletTransferResponse> {
    const amount = this.normalizePositiveAmount(dto.amount);
    const recipient = await this.resolveTransferRecipient(dto);

    if (recipient.id === senderUserId) {
      throw new BadRequestException(
        'Impossible de partager des jetons avec votre propre compte',
      );
    }

    const transferId = dto.idempotencyKey ? walletTransferId(senderUserId, dto.idempotencyKey) : randomUUID();
    const note = dto.note?.trim();

    return this.dataSource.transaction(async (manager) => {
      const userIds = [senderUserId, recipient.id].sort();
      const accounts = new Map<string, WalletAccount>();

      for (const userId of userIds) {
        accounts.set(
          userId,
          await this.getOrCreateAccountWithManager(manager, userId),
        );
      }

      const senderAccount = accounts.get(senderUserId);
      const recipientAccount = accounts.get(recipient.id);

      if (!senderAccount || !recipientAccount) {
        throw new NotFoundException('Compte de jetons introuvable');
      }

      // All transfers from this sender share its account row lock, including on
      // separate API workers. Read the ledger AFTER acquiring the ordered locks.
      if (dto.idempotencyKey) {
        const senderEntry = await manager.findOne(WalletLedgerEntry, { where: {
          userId: senderUserId, relatedEntityType: this.TRANSFER_RELATED_ENTITY_TYPE,
          relatedEntityId: transferId, type: WalletLedgerEntryType.TRANSFER_OUT,
        } });
        if (senderEntry) {
          const recipientEntry = await manager.findOne(WalletLedgerEntry, { where: {
            relatedEntityType: this.TRANSFER_RELATED_ENTITY_TYPE,
            relatedEntityId: transferId, type: WalletLedgerEntryType.TRANSFER_IN,
          } });
          const description = note ? `Partage de jetons vers ${recipient.id}: ${note}` : `Partage de jetons vers ${recipient.id}`;
          if (!recipientEntry || recipientEntry.userId !== recipient.id ||
              Number(senderEntry.amount) !== -amount || senderEntry.description !== description) {
            throw new BadRequestException('Cette référence correspond déjà à un autre transfert. Vérifiez votre historique.');
          }
          return { transferId, amount, currency: senderAccount.currency, senderAccount,
            recipientAccount, senderEntry, recipientEntry, recipient: {
              id: recipient.id, firstName: recipient.firstName, lastName: recipient.lastName,
              phone: recipient.phone ?? null, email: recipient.email ?? null,
            } };
        }
      }

      const senderNextBalance = this.roundMoney(
        Number(senderAccount.balance) - amount,
      );
      if (senderNextBalance < 0) {
        throw new BadRequestException(
          'Solde de jetons insuffisant pour partager des jetons',
        );
      }

      const senderWithdrawableAmount = applyTokenMovement(
        senderAccount,
        -amount,
      );
      await manager.save(senderAccount);
      const senderEntry = await this.createLedgerEntryWithManager(manager, {
        account: senderAccount,
        userId: senderUserId,
        amount: -amount,
        balanceAfter: senderNextBalance,
        type: WalletLedgerEntryType.TRANSFER_OUT,
        withdrawableAmount: senderWithdrawableAmount,
        relatedEntityType: this.TRANSFER_RELATED_ENTITY_TYPE,
        relatedEntityId: transferId,
        description: note
          ? `Partage de jetons vers ${recipient.id}: ${note}`
          : `Partage de jetons vers ${recipient.id}`,
      });

      const recipientNextBalance = this.roundMoney(
        Number(recipientAccount.balance) + amount,
      );
      applyTokenMovement(recipientAccount, amount, -senderWithdrawableAmount);
      await manager.save(recipientAccount);
      const recipientEntry = await this.createLedgerEntryWithManager(manager, {
        account: recipientAccount,
        userId: recipient.id,
        amount,
        balanceAfter: recipientNextBalance,
        type: WalletLedgerEntryType.TRANSFER_IN,
        withdrawableAmount: -senderWithdrawableAmount,
        relatedEntityType: this.TRANSFER_RELATED_ENTITY_TYPE,
        relatedEntityId: transferId,
        description: note
          ? `Jetons reçus de ${senderUserId}: ${note}`
          : `Jetons reçus de ${senderUserId}`,
      });

      this.logger.warn(
        `Wallet tokens transferred: transferId=${transferId}, sender=${senderUserId}, recipient=${recipient.id}, amount=${amount}`,
      );

      return {
        transferId,
        amount,
        currency: senderAccount.currency,
        senderAccount,
        recipientAccount,
        senderEntry,
        recipientEntry,
        recipient: {
          id: recipient.id,
          firstName: recipient.firstName,
          lastName: recipient.lastName,
          phone: recipient.phone ?? null,
          email: recipient.email ?? null,
        },
      };
    });
  }

  async awardLoyaltyForBooking(
    booking: Booking,
    grossAmount: number,
  ): Promise<WalletLedgerEntry | null> {
    if (!this.isCompletedPassengerRide(booking)) return null;
    return this.creditTripLoyalty(
      booking.passengerId,
      booking.tripId,
      this.calculateLoyaltyBonus(booking, grossAmount),
      true,
    );
  }

  async awardBaseLoyaltyForBooking(
    booking: Booking,
  ): Promise<WalletLedgerEntry | null> {
    if (!this.isCompletedPassengerRide(booking)) return null;
    return this.creditTripLoyalty(booking.passengerId, booking.tripId, 0, true);
  }

  async awardLoyaltyForCompletedTrip(
    trip: Trip,
  ): Promise<WalletLedgerEntry | null> {
    // Expired, never-started trips are also marked COMPLETED by the scheduler.
    if (
      trip.status !== TripStatus.COMPLETED ||
      !trip.startedAt ||
      !trip.completedAt
    )
      return null;
    const startedAt = new Date(trip.startedAt).getTime();
    const completedAt = new Date(trip.completedAt).getTime();
    if (
      !Number.isFinite(startedAt) ||
      !Number.isFinite(completedAt) ||
      completedAt < startedAt
    )
      return null;
    return this.creditTripLoyalty(trip.driverId, trip.id, 0, false);
  }

  private isCompletedPassengerRide(booking: Booking): boolean {
    return (
      booking.status === BookingStatus.COMPLETED &&
      !!booking.tripId &&
      Boolean(
        booking.pickedUp ||
        booking.pickedUpAt ||
        booking.pickedUpConfirmedByPassenger ||
        booking.pickedUpConfirmedAt,
      )
    );
  }

  private async creditTripLoyalty(
    userId: string,
    tripId: string,
    bonus: number,
    passenger: boolean,
  ): Promise<WalletLedgerEntry | null> {
    const credits: WalletLedgerEntry[] = [];
    const result = await this.dataSource.transaction(async (manager) => {
      // Lock an existing row even for the first wallet creation. All loyalty
      // retries for this user serialize before checking the immutable ledger.
      const user = await manager.findOne(User, {
        where: { id: userId },
        select: ['id'],
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('Utilisateur introuvable');

      if (passenger) {
        // Old versions combined base and bonus in a booking-linked entry.
        // Preserve these credits; a callback/retry must not credit them again,
        // even if the passenger has another booking on the same trip.
        const legacy = await manager
          .createQueryBuilder(WalletLedgerEntry, 'entry')
          .innerJoin(Booking, 'booking', 'booking.id = entry.relatedEntityId')
          .where('entry.userId = :userId', { userId })
          .andWhere('entry.type = :type', {
            type: WalletLedgerEntryType.LOYALTY_REWARD,
          })
          .andWhere('entry.relatedEntityType = :entityType', {
            entityType: 'booking',
          })
          .andWhere('booking.tripId = :tripId', { tripId })
          .getOne();
        if (legacy) return legacy;
      }

      const rewards = [
        {
          relatedEntityType: 'trip_loyalty_base',
          amount: this.TRIP_LOYALTY_BASE_REWARD,
        },
      ];
      if (bonus > 0)
        rewards.push({
          relatedEntityType: 'trip_loyalty_bonus',
          amount: bonus,
        });
      let account: WalletAccount | null = null;
      let result: WalletLedgerEntry | null = null;
      for (const reward of rewards) {
        const criteria = {
          userId,
          type: WalletLedgerEntryType.LOYALTY_REWARD,
          relatedEntityType: reward.relatedEntityType,
          relatedEntityId: tripId,
        };
        const existing = await manager.findOne(WalletLedgerEntry, {
          where: criteria,
        });
        if (existing) {
          result = existing;
          continue;
        }

        account ??= await this.getOrCreateAccountWithManager(manager, userId);
        applyTokenMovement(account, reward.amount);
        await manager.save(account);
        result = await this.createLedgerEntryWithManager(manager, {
          account,
          ...criteria,
          amount: reward.amount,
          balanceAfter: account.balance,
          description:
            reward.relatedEntityType === 'trip_loyalty_base'
              ? `Jeton de fidélité pour le trajet ${tripId}`
              : `Bonus de fidélité pour le trajet ${tripId}`,
        });
        credits.push(result);
      }
      return result;
    });
    for (const entry of credits) {
      this.logger.warn(
        `TRIP_LOYALTY_COMMITTED userId=${userId} tripId=${tripId} component=${entry.relatedEntityType} amount=${entry.amount}`,
      );
    }
    return result;
  }

  async ensureSufficientPoints(userId: string, amount: number): Promise<void> {
    const account = await this.getOrCreateAccount(userId);
    if (Number(account.balance) < amount) {
      throw new BadRequestException('Solde de jetons insuffisant');
    }
  }

  public getPointsCurrency(): string {
    return (
      this.configService.get<string>('ZWANGA_POINTS_CURRENCY')?.trim() ||
      this.DEFAULT_POINTS_CURRENCY
    ).toUpperCase();
  }

  async awardSubscriptionPaymentTokens(
    subscription: {
      id: string;
      userId: string;
    },
    paymentTransactionId?: string | null,
    manager?: EntityManager,
  ): Promise<WalletLedgerEntry> {
    const entryCriteria = {
      userId: subscription.userId,
      type: WalletLedgerEntryType.SUBSCRIPTION_REWARD,
      relatedEntityType: this.SUBSCRIPTION_RELATED_ENTITY_TYPE,
      relatedEntityId: subscription.id,
    };
    const existingEntry = await (manager?.getRepository(WalletLedgerEntry) ?? this.ledgerRepository).findOne({
      where: entryCriteria,
      order: { createdAt: 'DESC' },
    });
    if (existingEntry) {
      return existingEntry;
    }

    try {
      return await this.changeBalance({
        userId: subscription.userId,
        amount: this.SUBSCRIPTION_PAYMENT_REWARD_TOKENS,
        type: WalletLedgerEntryType.SUBSCRIPTION_REWARD,
        relatedEntityType: this.SUBSCRIPTION_RELATED_ENTITY_TYPE,
        relatedEntityId: subscription.id,
        paymentTransactionId: paymentTransactionId ?? null,
        description: `Bonus de 25 jetons pour l’abonnement ${subscription.id}`,
      }, manager);
    } catch (error) {
      // An enclosing transaction must roll back; a second connection cannot
      // recover a uniqueness error while this transaction is aborted.
      if (manager) throw error;
      if (this.isUniqueConstraintViolation(error)) {
        const concurrentEntry = await this.ledgerRepository.findOne({
          where: entryCriteria,
          order: { createdAt: 'DESC' },
        });
        if (concurrentEntry) {
          return concurrentEntry;
        }
      }
      throw error;
    }
  }

  public getSubscriptionPaymentRewardTokens(): number {
    return this.SUBSCRIPTION_PAYMENT_REWARD_TOKENS;
  }

  public convertMoneyToPoints(
    amount: number,
    currency?: string | null,
  ): number {
    const normalizedAmount = this.normalizeNonNegativeAmount(amount);
    if (normalizedAmount <= 0) {
      return 0;
    }
    return this.roundMoney(
      normalizedAmount / this.getPointValueForCurrency(currency),
    );
  }

  private convertBookingMoneyToPoints(booking: Booking, amount: number): number {
    // The existing immutable booking quote was captured for every payment mode,
    // not only cash. Preserve it for retries/refunds of pre-change bookings.
    const quotedValue = Number(booking.cashCommissionTokenValue);
    if (Number.isFinite(quotedValue) && quotedValue > 0) {
      return this.roundMoney(
        this.normalizeNonNegativeAmount(amount) / quotedValue,
      );
    }
    return this.convertMoneyToPoints(amount, booking.paymentCurrency);
  }

  public convertPointsToMoney(
    points: number,
    currency?: string | null,
  ): number {
    const normalizedPoints = this.normalizeNonNegativeAmount(points);
    if (normalizedPoints <= 0) {
      return 0;
    }
    return this.roundMoney(
      normalizedPoints * this.getPointValueForCurrency(currency),
    );
  }

  private async resolveTransferRecipient(
    dto: TransferWalletPointsDto,
  ): Promise<User> {
    const where: FindOptionsWhere<User>[] = [];
    const recipientUserId = dto.recipientUserId?.trim();
    const recipientPhone = dto.recipientPhone?.trim();
    const recipientEmail = dto.recipientEmail?.trim().toLowerCase();

    if (recipientUserId) {
      where.push({ id: recipientUserId, isActive: true });
    }
    if (recipientPhone) {
      where.push({
        phone: In(this.buildPhoneSearchCandidates(recipientPhone)),
        isActive: true,
      });
    }
    if (recipientEmail) {
      where.push({ email: recipientEmail, isActive: true });
    }

    if (!where.length) {
      throw new BadRequestException(
        'Veuillez renseigner le destinataire des jetons',
      );
    }

    const recipient = await this.userRepository.findOne({ where });
    if (!recipient) {
      throw new NotFoundException('Utilisateur destinataire introuvable');
    }

    return recipient;
  }

  private buildPhoneSearchCandidates(phone: string): string[] {
    const candidates = new Set<string>();
    const trimmed = phone.trim();
    const compact = trimmed.replace(/[\s().-]/g, '');
    const digits = compact.replace(/\D/g, '');
    const defaultCountryCode = (
      this.configService.get<string>('DEFAULT_COUNTRY_CODE') || '+243'
    ).replace(/\D/g, '');

    if (trimmed) {
      candidates.add(trimmed);
    }
    if (compact) {
      candidates.add(compact);
    }
    if (!digits) {
      return [...candidates];
    }

    candidates.add(digits);

    const addInternationalVariants = (internationalDigits: string) => {
      if (!internationalDigits) {
        return;
      }
      candidates.add(`+${internationalDigits}`);
      candidates.add(internationalDigits);

      if (internationalDigits.startsWith(defaultCountryCode)) {
        const nationalDigits = internationalDigits.slice(
          defaultCountryCode.length,
        );
        if (nationalDigits) {
          candidates.add(nationalDigits);
          candidates.add(`0${nationalDigits}`);
        }
      }
    };

    if (digits.startsWith('00')) {
      addInternationalVariants(digits.slice(2));
    } else if (digits.startsWith(defaultCountryCode)) {
      addInternationalVariants(digits);
    } else if (digits.startsWith('0')) {
      addInternationalVariants(`${defaultCountryCode}${digits.slice(1)}`);
      candidates.add(digits);
    } else {
      addInternationalVariants(`${defaultCountryCode}${digits}`);
    }

    return [...candidates];
  }

  private async applyTopUpPayment(
    payment: PaymentTransaction,
  ): Promise<WalletAccount> {
    if (
      payment.purpose !== PaymentPurpose.WALLET_TOP_UP ||
      payment.relatedEntityType !== this.TOP_UP_RELATED_ENTITY_TYPE ||
      !payment.userId
    ) {
      throw new BadRequestException(
        'Cette transaction ne correspond pas à une recharge de jetons',
      );
    }

    if (payment.status !== PaymentStatus.SUCCEEDED) {
      return this.getOrCreateAccount(payment.userId);
    }

    const existingEntry = await this.ledgerRepository.findOne({
      where: {
        paymentTransactionId: payment.id,
        type: WalletLedgerEntryType.TOP_UP,
      },
    });
    if (existingEntry) {
      return this.getOrCreateAccount(payment.userId);
    }

    // Old succeeded payments could have been marked from unverified callbacks.
    // Never grant a new cash-redeemable credit from that local status alone.
    if (!hasVerifiedWalletTopUpProof(payment)) {
      throw new BadRequestException(
        'La recharge doit être confirmée par le prestataire de paiement avant de créditer des jetons retirables',
      );
    }

    await this.changeBalance({
      userId: payment.userId,
      amount: this.getPurchasedTokenQuantity(payment),
      type: WalletLedgerEntryType.TOP_UP,
      relatedEntityType: this.TOP_UP_RELATED_ENTITY_TYPE,
      relatedEntityId: payment.userId,
      paymentTransactionId: payment.id,
      description: `Recharge de jetons ${payment.provider === 'pawapay' ? 'PawaPay' : 'FlexPay'} ${payment.reference}`,
    });

    return this.getOrCreateAccount(payment.userId);
  }

  private getPurchasedTokenQuantity(payment: PaymentTransaction): number {
    // New purchases carry a structured quote. The exact, server-generated
    // legacy description preserves pending purchases made before this change.
    const legacy = /^Achat de (\d+(?:\.\d{1,2})?) jetons Zwanga$/.exec(
      payment.description ?? '',
    );
    const quantity = Number(payment.tokenQuantity ?? legacy?.[1]);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new BadRequestException(
        'La quantité de jetons de cette recharge doit être vérifiée avant son crédit.',
      );
    }
    return this.roundMoney(quantity);
  }

  private async getOrCreateAccount(userId: string): Promise<WalletAccount> {
    let account = await this.accountRepository.findOne({
      where: { userId, type: WalletAccountType.POINTS },
    });

    if (!account) {
      account = this.accountRepository.create({
        userId,
        type: WalletAccountType.POINTS,
        balance: 0,
        currency: this.getPointsCurrency(),
      });
      account = await this.accountRepository.save(account);
    }

    return account;
  }

  private async getOrCreateAccountWithManager(
    manager: EntityManager,
    userId: string,
  ): Promise<WalletAccount> {
    let account = await manager.findOne(WalletAccount, {
      where: { userId, type: WalletAccountType.POINTS },
      lock: { mode: 'pessimistic_write' },
    });

    if (!account) {
      account = manager.create(WalletAccount, {
        userId,
        type: WalletAccountType.POINTS,
        balance: 0,
        currency: this.getPointsCurrency(),
      });
      account = await manager.save(account);
    }

    return account;
  }

  private async createLedgerEntryWithManager(
    manager: EntityManager,
    input: {
      account: WalletAccount;
      userId: string;
      amount: number;
      withdrawableAmount?: number;
      balanceAfter: number;
      type: WalletLedgerEntryType;
      relatedEntityType?: string | null;
      relatedEntityId?: string | null;
      paymentTransactionId?: string | null;
      description?: string | null;
    },
  ): Promise<WalletLedgerEntry> {
    const entry = manager.create(WalletLedgerEntry, {
      accountId: input.account.id,
      userId: input.userId,
      accountType: WalletAccountType.POINTS,
      type: input.type,
      amount: this.roundMoney(input.amount),
      withdrawableAmount: input.withdrawableAmount ?? 0,
      balanceAfter: this.roundMoney(input.balanceAfter),
      currency: input.account.currency,
      relatedEntityType: input.relatedEntityType ?? null,
      relatedEntityId: input.relatedEntityId ?? null,
      paymentTransactionId: input.paymentTransactionId ?? null,
      description: input.description ?? null,
    });

    return manager.save(entry);
  }

  private async changeBalance(input: {
    userId: string;
    amount: number;
    type: WalletLedgerEntryType;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
    paymentTransactionId?: string | null;
    description?: string | null;
  }, transactionManager?: EntityManager): Promise<WalletLedgerEntry> {
    let amount = this.roundMoney(input.amount);
    if (!amount) {
      throw new BadRequestException('Le montant de jetons est invalide');
    }

    const apply = async (manager: EntityManager) => {
      // Serialize fare-adjustment retries even when this passenger has no wallet yet.
      // All callers lock the booking before the wallet, and recheck the ledger inside the transaction.
      if (
        input.type === WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT &&
        input.relatedEntityId
      ) {
        await manager.findOne(Booking, {
          where: { id: input.relatedEntityId },
          lock: { mode: 'pessimistic_write' },
        });
        const existing = await manager.findOne(WalletLedgerEntry, {
          where: {
            userId: input.userId,
            type: input.type,
            relatedEntityType: input.relatedEntityType!,
            relatedEntityId: input.relatedEntityId,
          },
        });
        if (existing) return existing;
      }
      let account = await manager.findOne(WalletAccount, {
        where: { userId: input.userId, type: WalletAccountType.POINTS },
        lock: { mode: 'pessimistic_write' },
      });

      if (!account) {
        account = manager.create(WalletAccount, {
          userId: input.userId,
          type: WalletAccountType.POINTS,
          balance: 0,
          currency: this.getPointsCurrency(),
        });
        account = await manager.save(account);
      }

      // Every balance writer serializes on the account before checking retries.
      const duplicate = await manager.findOne(WalletLedgerEntry, {
        where:
          input.type === WalletLedgerEntryType.TOP_UP
            ? {
                type: input.type,
                paymentTransactionId: input.paymentTransactionId!,
              }
            : {
                userId: input.userId,
                type: input.type,
                relatedEntityType: input.relatedEntityType!,
                relatedEntityId: input.relatedEntityId!,
              },
      });
      if (duplicate) return duplicate;

      let purchasedCredit =
        input.type === WalletLedgerEntryType.TOP_UP ? amount : 0;
      if (
        [
          WalletLedgerEntryType.BOOKING_REFUND,
          WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT,
        ].includes(input.type)
      ) {
        const debit = await manager.findOne(WalletLedgerEntry, {
          where: {
            userId: input.userId,
            type: WalletLedgerEntryType.BOOKING_PAYMENT,
            relatedEntityType: 'booking',
            relatedEntityId: input.relatedEntityId!,
          },
        });
        if (debit) {
          const refunds = await manager.find(WalletLedgerEntry, {
            where: {
              userId: input.userId,
              relatedEntityType: 'booking',
              relatedEntityId: input.relatedEntityId!,
              type: In([
                WalletLedgerEntryType.BOOKING_REFUND,
                WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT,
              ]),
            },
          });
          if (input.type === WalletLedgerEntryType.BOOKING_REFUND) {
            amount = this.roundMoney(
              Math.abs(Number(debit.amount)) -
                refunds.reduce((sum, entry) => sum + Number(entry.amount), 0),
            );
            if (amount <= 0)
              throw new BadRequestException(
                'Cette réservation est déjà entièrement remboursée',
              );
          }
          purchasedCredit = refundablePurchasedTokens(debit, refunds, amount);
        }
        // Legacy allocations and electronic fare credits without a token debit
        // remain non-withdrawable: no guessed provenance.
      }

      const nextBalance = this.roundMoney(Number(account.balance) + amount);
      if (nextBalance < 0) {
        throw new BadRequestException('Solde de jetons insuffisant');
      }

      const withdrawableAmount = applyTokenMovement(
        account,
        amount,
        purchasedCredit,
      );
      await manager.save(account);

      const entry = manager.create(WalletLedgerEntry, {
        accountId: account.id,
        userId: input.userId,
        accountType: WalletAccountType.POINTS,
        type: input.type,
        amount,
        withdrawableAmount,
        balanceAfter: nextBalance,
        currency: account.currency,
        relatedEntityType: input.relatedEntityType ?? null,
        relatedEntityId: input.relatedEntityId ?? null,
        paymentTransactionId: input.paymentTransactionId ?? null,
        description: input.description ?? null,
      });

      const savedEntry = await manager.save(entry);
      this.logger.warn(
        `Wallet balance changed: userId=${input.userId}, type=${input.type}, amount=${amount}, balanceAfter=${nextBalance}`,
      );
      return savedEntry;
    };
    return transactionManager ? apply(transactionManager) : this.dataSource.transaction(apply);
  }

  private async findBookingEntry(
    userId: string,
    bookingId: string,
    type: WalletLedgerEntryType,
    manager?: EntityManager,
  ): Promise<WalletLedgerEntry | null> {
    return (manager?.getRepository(WalletLedgerEntry) ?? this.ledgerRepository).findOne({
      where: {
        userId,
        type,
        relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
        relatedEntityId: bookingId,
      },
      order: { createdAt: 'DESC' },
    });
  }

  private calculateLoyaltyBonus(booking: Booking, grossAmount: number): number {
    if (
      ![TripPaymentMode.POINTS, TripPaymentMode.ELECTRONIC].includes(
        booking.paymentMode,
      ) ||
      booking.paymentStatus !== BookingPaymentStatus.SUCCEEDED ||
      !Number.isFinite(Number(grossAmount)) ||
      Number(grossAmount) <= 0
    )
      return 0;
    const distanceReward = this.calculateDistanceLoyaltyReward(booking);
    if (distanceReward > 0) {
      return distanceReward;
    }

    const amount = Number(grossAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return 0;
    }

    const loyaltyMoneyValue = this.roundMoney(amount * this.getLoyaltyRate());
    if (loyaltyMoneyValue <= 0) {
      return 0;
    }

    return this.roundMoney(
      this.convertMoneyToPoints(loyaltyMoneyValue, booking.paymentCurrency),
    );
  }

  private isUniqueConstraintViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === '23505',
    );
  }

  private calculateDistanceLoyaltyReward(booking: Booking): number {
    const distanceMeters = Number(
      booking.travelledDistanceMeters ?? booking.plannedDistanceMeters ?? 0,
    );
    if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
      return 0;
    }

    const pointsPerKm = this.getLoyaltyPointsPerKm();
    if (pointsPerKm <= 0) {
      return 0;
    }

    const reward = this.roundMoney((distanceMeters / 1000) * pointsPerKm);
    return Math.max(this.getLoyaltyMinReward(), reward);
  }

  private getLoyaltyRate(): number {
    const raw =
      this.configService.get<string | number>('ZWANGA_LOYALTY_RATE') ??
      this.DEFAULT_LOYALTY_RATE;
    const rate = Number(raw);
    if (!Number.isFinite(rate) || rate < 0) {
      return this.DEFAULT_LOYALTY_RATE;
    }

    return rate;
  }

  private getLoyaltyPointsPerKm(): number {
    const raw =
      this.configService.get<string | number>('ZWANGA_LOYALTY_POINTS_PER_KM') ??
      this.DEFAULT_LOYALTY_POINTS_PER_KM;
    const pointsPerKm = Number(raw);
    if (!Number.isFinite(pointsPerKm) || pointsPerKm < 0) {
      return this.DEFAULT_LOYALTY_POINTS_PER_KM;
    }

    return pointsPerKm;
  }

  private getLoyaltyMinReward(): number {
    const raw =
      this.configService.get<string | number>('ZWANGA_LOYALTY_MIN_REWARD') ??
      this.DEFAULT_LOYALTY_MIN_REWARD;
    const minReward = Number(raw);
    if (!Number.isFinite(minReward) || minReward < 0) {
      return this.DEFAULT_LOYALTY_MIN_REWARD;
    }

    return minReward;
  }

  private getPointValueCurrency(): string {
    return (
      this.configService.get<string>('ZWANGA_POINT_VALUE_CURRENCY')?.trim() ||
      this.configService.get<string>('TRIP_PAYMENT_CURRENCY')?.trim() ||
      'CDF'
    ).toUpperCase();
  }

  private getPointValueForCurrency(currency?: string | null): number {
    const normalizedCurrency = (
      currency?.trim() || this.getPointValueCurrency()
    ).toUpperCase();
    if (normalizedCurrency === 'CDF') return TOKEN_VALUE_CDF;
    const raw =
      this.configService.get<string | number>(
        `ZWANGA_POINT_VALUE_${normalizedCurrency}`,
      ) ??
      (normalizedCurrency === this.getPointValueCurrency()
        ? this.configService.get<string | number>('ZWANGA_POINT_VALUE')
        : undefined);
    const pointValue = Number(raw);
    if (!Number.isFinite(pointValue) || pointValue <= 0) {
      throw new BadRequestException(
        `Valeur du jeton non configurée pour ${normalizedCurrency}`,
      );
    }

    return pointValue;
  }

  private getTopUpFlexPayCallbackUrl(): string {
    const explicitUrl = this.configService
      .get<string>('FLEXPAY_WALLET_CALLBACK_URL')
      ?.trim();
    if (explicitUrl) {
      return explicitUrl;
    }

    const configuredBaseUrl =
      this.configService.get<string>('FLEXPAY_CALLBACK_BASE_URL')?.trim() ||
      this.configService.get<string>('PUBLIC_API_BASE_URL')?.trim();

    if (configuredBaseUrl) {
      return this.joinUrl(configuredBaseUrl, 'wallet/topups/flexpay/callback');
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
      'wallet/topups/flexpay/callback',
    );
  }

  private buildPaymentResponse(
    account: WalletAccount,
    payment: PaymentTransaction | null,
  ): WalletPaymentResponse {
    return {
      account,
      payment: {
        transactionId: payment?.id ?? null,
        method: payment?.method ?? null,
        reference: payment?.reference ?? null,
        orderNumber: payment?.orderNumber ?? (payment?.purpose === PaymentPurpose.WALLET_TOP_UP ? payment.reference : null),
        status: payment?.status ?? null,
        statusCode: payment?.providerStatusCode ?? null,
        message: payment
          ? this.paymentsService.getClientPaymentMessage(payment)
          : null,
        paymentUrl: payment?.paymentUrl ?? null,
        amount: Number(payment?.amount ?? 0),
        currency: payment?.currency ?? account.currency,
      },
    };
  }

  private logWalletPaymentResponse(
    step: string,
    response: WalletPaymentResponse,
  ): void {
    this.logger.warn(
      `${step}: response=${this.paymentsService.formatLogPayload({
        accountId: response.account.id,
        userId: response.account.userId,
        balance: Number(response.account.balance ?? 0),
        currency: response.account.currency,
        payment: response.payment,
      })}`,
    );
  }

  private normalizePositiveAmount(value: number): number {
    const amount = this.roundMoney(Number(value));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Le montant de jetons est invalide');
    }
    return amount;
  }

  private normalizeNonNegativeAmount(value: number): number {
    const amount = this.roundMoney(Number(value));
    if (!Number.isFinite(amount) || amount < 0) {
      throw new BadRequestException('Le montant de jetons est invalide');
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
