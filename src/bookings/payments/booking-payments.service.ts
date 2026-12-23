import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import type { Trip } from '../../trips/entities/trip.entity';
import { PaymentsService } from '../../payments/payments.service';
import {
  PaymentMethod,
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../../payments/entities/payment-transaction.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import {
  FlexPayCallbackDto,
  InitiatePaymentDto,
} from '../../payments/dto/payment.dto';
import {
  BookingPaymentRepository,
  type BookingPaymentTransaction,
} from '../repositories/booking-payment.repository';
import { canApplyBookingPayment } from '../booking-payment-transition';
import { resolveBookingGrossPaymentAmount } from '../booking-fare.policy';
import {
  applyBookingSubsidy,
  canReserveBookingSubsidy,
  isBookingSubsidyReserved,
  subsidyEnabled,
  subsidyPassengerRate,
  tripPaymentCurrency,
} from '../booking-subsidy.policy';
import { prepareBookingForElectronicPayment } from './booking-payment.policy';
import type {
  BookingPaymentResponse,
  BookingFlexPayCallbackResponse,
} from './booking-payment.model';

/** Per-call bridge until shared completion/settlement effects are extracted.
 * No mutable callback or facade dependency is stored on this singleton. */
export interface BookingPaymentEffects {
  invalidateBookingCaches(booking: Booking): Promise<void>;
  finalizeCompletedBooking(booking: Booking): Promise<void>;
}

@Injectable()
export class BookingPaymentsService {
  private readonly logger = new Logger(BookingPaymentsService.name);
  private readonly BOOKING_RELATED_ENTITY_TYPE = 'booking';
  constructor(
    private readonly repository: BookingPaymentRepository,
    private readonly paymentsService: PaymentsService,
    private readonly configService: ConfigService,
  ) {}

  async initiateBookingPayment(
    bookingId: string,
    passengerId: string,
    dto: InitiatePaymentDto,
    effects: BookingPaymentEffects,
  ): Promise<BookingPaymentResponse> {
    this.logger.log(
      `Initiating trip payment for booking ${bookingId} by passenger ${passengerId}`,
    );

    const currency = this.getTripPaymentCurrency();
    // Fare preparation must not save an old PENDING snapshot over a callback's
    // SUCCEEDED state. Provider calls happen only after this short transaction.
    const booking = await this.repository.withLockedBooking(
      bookingId,
      async (transaction) => {
        const current = transaction.booking;
        this.ensurePassengerOwnsBooking(current, passengerId);
        prepareBookingForElectronicPayment(current);
        const trip = await transaction.findTrip();
        if (!trip) throw new NotFoundException('Trajet non trouvé');
        current.trip = trip;
        if (current.paymentStatus !== BookingPaymentStatus.SUCCEEDED) {
          current.paymentCurrency = currency;
          await this.applySubsidy(current, trip, transaction);
          if (Number(current.paymentAmount ?? 0) <= 0) {
            current.paymentStatus = BookingPaymentStatus.NOT_REQUIRED;
            current.paidAt = current.paidAt ?? new Date();
          }
          return transaction.saveWithSubsidyFallback(trip);
        }
        return current;
      },
    );
    const amount = Number(booking.paymentAmount ?? 0);
    if (amount <= 0) {
      await effects.invalidateBookingCaches(booking);
      const response = this.buildPaymentResponse(booking, null);
      this.logBookingPaymentResponse('Trip payment not required', response);
      return response;
    }

    if (booking.paymentStatus === BookingPaymentStatus.SUCCEEDED) {
      const paidPayment = await this.findCurrentPaymentForBooking(
        booking,
        passengerId,
      );
      const response = this.buildPaymentResponse(booking, paidPayment);
      this.logBookingPaymentResponse(
        'Trip payment already succeeded',
        response,
      );
      return response;
    }

    const reusablePayment = await this.findReusablePaymentForBooking(
      booking,
      passengerId,
      dto.method,
    );
    if (reusablePayment) {
      const savedBooking = await this.applyPaymentToBooking(
        booking,
        reusablePayment,
        effects,
      );
      const response = this.buildPaymentResponse(savedBooking, reusablePayment);
      this.logBookingPaymentResponse(
        'Trip payment reused pending transaction',
        response,
      );
      return response;
    }

    const payment = await this.paymentsService.initiatePayment({
      userId: passengerId,
      purpose: PaymentPurpose.TRIP_BOOKING,
      relatedEntityType: this.BOOKING_RELATED_ENTITY_TYPE,
      relatedEntityId: booking.id,
      method: dto.method,
      phone: dto.phone,
      amount,
      currency,
      description: this.buildTripPaymentDescription(booking),
      callbackUrl: this.getBookingFlexPayCallbackUrl(),
      approveUrl: dto.approveUrl,
      cancelUrl: dto.cancelUrl,
      declineUrl: dto.declineUrl,
      referencePrefix: 'TRIP',
      preferredProvider: dto.preferredProvider,
      pawaPayOperator: dto.pawaPayOperator,
      pawaPayOperatorConfirmed: dto.pawaPayOperatorConfirmed,
    });

    const savedBooking = await this.applyPaymentToBooking(
      booking,
      payment,
      effects,
    );
    this.logger.log(
      `Trip payment initialized: bookingId=${savedBooking.id}, paymentId=${payment.id}, amount=${amount} ${currency}`,
    );

    const response = this.buildPaymentResponse(savedBooking, payment);
    this.logBookingPaymentResponse('Trip payment initialized', response);
    return response;
  }

  async handleFlexPayCallback(
    dto: FlexPayCallbackDto,
    effects: BookingPaymentEffects,
  ): Promise<BookingFlexPayCallbackResponse> {
    this.logger.log('Booking FlexPay callback received');

    const payment = await this.paymentsService.handleFlexPayCallback(dto);
    const booking = await this.findBookingForPayment(payment);
    const savedBooking = await this.applyPaymentToBooking(
      booking,
      payment,
      effects,
    );

    this.logger.log(
      `Booking payment callback applied: bookingId=${savedBooking.id}, paymentId=${payment.id}, paymentStatus=${payment.status}, bookingPaymentStatus=${savedBooking.paymentStatus}`,
    );

    const response = this.buildCallbackResponse(
      savedBooking,
      payment,
      payment.status === PaymentStatus.SUCCEEDED,
    );
    this.logger.log(
      `Booking payment callback response: response=${this.paymentsService.formatLogPayload(response)}`,
    );
    return response;
  }

  async checkBookingPaymentStatus(
    passengerId: string,
    orderNumber: string,
    effects: BookingPaymentEffects,
  ): Promise<BookingPaymentResponse> {
    this.logger.log(
      `Booking payment status check requested: passengerId=${passengerId}, orderNumber=${orderNumber}`,
    );

    const payment = await this.paymentsService.checkPaymentStatus(
      orderNumber,
      passengerId,
    );
    const booking = await this.findBookingForPayment(payment, passengerId);
    const savedBooking = await this.applyPaymentToBooking(
      booking,
      payment,
      effects,
    );

    const response = this.buildPaymentResponse(savedBooking, payment);
    this.logBookingPaymentResponse('Booking payment status check', response);
    return response;
  }

  async findCurrentPaymentForBooking(
    booking: Booking,
    passengerId?: string,
  ): Promise<PaymentTransaction | null> {
    if (booking.paymentTransactionId) {
      try {
        return await this.paymentsService.findTransactionById(
          booking.paymentTransactionId,
          passengerId,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Unable to load payment ${booking.paymentTransactionId} for booking ${booking.id}: ${message}`,
        );
      }
    }

    return this.paymentsService.findLatestTransactionForRelatedEntity(
      this.BOOKING_RELATED_ENTITY_TYPE,
      booking.id,
      passengerId,
    );
  }

  private async findReusablePaymentForBooking(
    booking: Booking,
    passengerId: string,
    paymentMethod?: PaymentMethod,
  ): Promise<PaymentTransaction | null> {
    const payment = await this.findCurrentPaymentForBooking(
      booking,
      passengerId,
    );

    if (!payment) {
      return null;
    }

    // Changing method or fare does not prove that the original debit failed.
    // An uncertain/pending attempt must be resolved before another can be sent.
    return [PaymentStatus.PENDING, PaymentStatus.INITIATED].includes(
      payment.status,
    )
      ? payment
      : null;
  }

  async findBookingForPayment(
    payment: PaymentTransaction,
    passengerId?: string,
  ): Promise<Booking> {
    if (
      payment.purpose !== PaymentPurpose.TRIP_BOOKING ||
      payment.relatedEntityType !== this.BOOKING_RELATED_ENTITY_TYPE
    ) {
      throw new BadRequestException(
        'Cette transaction ne correspond pas à une réservation de trajet',
      );
    }

    const booking = await this.repository.findLinkedBooking(
      payment,
      passengerId,
    );

    if (!booking) {
      throw new NotFoundException('Réservation liée au paiement introuvable');
    }

    return booking;
  }

  async applyPaymentToBooking(
    booking: Booking,
    payment: PaymentTransaction,
    effects: BookingPaymentEffects,
  ): Promise<Booking> {
    let conflict = false;
    const savedBooking = await this.repository.withLockedBooking(
      booking.id,
      async (transaction) => {
        const current = transaction.booking;
        const trip = await transaction.findTrip();
        if (!trip) throw new NotFoundException('Trajet non trouvé');
        current.trip = trip;
        if (!canApplyBookingPayment(current, payment)) {
          if (
            payment.status === PaymentStatus.SUCCEEDED &&
            current.paymentTransactionId !== payment.id
          ) {
            await transaction.flagPaymentConflict(payment.id);
            conflict = true;
            this.logger.warn(
              `BOOKING_PAYMENT_REVIEW_REQUIRED bookingId=${current.id} paymentId=${payment.id}`,
            );
          }
          return current;
        }
        booking = current;
        const grossAmount = booking.trip
          ? resolveBookingGrossPaymentAmount(booking, booking.trip)
          : Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? 0);
        booking.paymentMode = TripPaymentMode.ELECTRONIC;
        booking.paymentReference = payment.reference;
        booking.paymentTransactionId = payment.id;
        booking.grossPaymentAmount = this.roundMoney(Math.max(0, grossAmount));
        // A repeated callback for a prepaid original fare must not overwrite an agreed interruption fare.
        if (!booking.interruptionFareLocked) {
          booking.paymentAmount = Number(
            payment.amount ?? booking.paymentAmount ?? 0,
          );
        }
        if (isBookingSubsidyReserved(booking)) {
          booking.zwangaSubsidyAmount = this.roundMoney(
            Math.max(
              0,
              Number(booking.grossPaymentAmount ?? 0) -
                Number(booking.paymentAmount ?? 0),
            ),
          );
          booking.passengerPaymentRate =
            booking.passengerPaymentRate ??
            (booking.grossPaymentAmount && booking.grossPaymentAmount > 0
              ? this.roundMoney(
                  Number(booking.paymentAmount ?? 0) /
                    booking.grossPaymentAmount,
                )
              : this.getFirstTripPassengerPaymentRate());
        }
        booking.paymentCurrency =
          payment.currency ||
          booking.paymentCurrency ||
          this.getTripPaymentCurrency();
        booking.paymentStatus = this.mapPaymentStatus(payment.status);

        if (payment.status === PaymentStatus.SUCCEEDED) {
          booking.paidAt = payment.paidAt ?? booking.paidAt ?? new Date();
        }

        return transaction.save();
      },
    );
    if (conflict) return savedBooking;
    await effects.invalidateBookingCaches(savedBooking);

    // A failed attempt is not a refund. Reversing a booking-wide reward here
    // could race with a successful retry. Explicit cancellations/refunds retain
    // their own reversal workflows; unsuccessful attempts never earn a reward.

    if (
      savedBooking.status === BookingStatus.COMPLETED &&
      savedBooking.paymentStatus === BookingPaymentStatus.SUCCEEDED
    ) {
      await effects.finalizeCompletedBooking(savedBooking);
    }

    return savedBooking;
  }

  private mapPaymentStatus(status: PaymentStatus): BookingPaymentStatus {
    switch (status) {
      case PaymentStatus.SUCCEEDED:
        return BookingPaymentStatus.SUCCEEDED;
      case PaymentStatus.FAILED:
        return BookingPaymentStatus.FAILED;
      case PaymentStatus.CANCELLED:
        return BookingPaymentStatus.CANCELLED;
      case PaymentStatus.INITIATED:
        return BookingPaymentStatus.INITIATED;
      case PaymentStatus.PENDING:
      default:
        return BookingPaymentStatus.PENDING;
    }
  }

  private buildPaymentResponse(
    booking: Booking,
    payment: PaymentTransaction | null,
  ): BookingPaymentResponse {
    const grossAmount = this.roundMoney(
      Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? 0),
    );
    const passengerAmount = this.roundMoney(
      Number(payment?.amount ?? booking.paymentAmount ?? 0),
    );
    return {
      booking,
      payment: {
        transactionId: payment?.id ?? booking.paymentTransactionId,
        method: payment?.method ?? null,
        reference: payment?.reference ?? booking.paymentReference,
        orderNumber: payment?.orderNumber ?? null,
        status: payment?.status ?? null,
        statusCode: payment?.providerStatusCode ?? null,
        message: payment
          ? this.paymentsService.getClientPaymentMessage(payment)
          : this.getBookingPaymentMessage(booking),
        paymentUrl: payment?.paymentUrl ?? null,
        amount: passengerAmount,
        grossAmount,
        passengerAmount,
        firstTripSubsidyApplied: Boolean(booking.firstTripSubsidyApplied),
        passengerPaymentRate:
          booking.passengerPaymentRate === null ||
          booking.passengerPaymentRate === undefined
            ? null
            : Number(booking.passengerPaymentRate),
        zwangaSubsidyAmount: this.roundMoney(
          Number(booking.zwangaSubsidyAmount ?? 0),
        ),
        currency: payment?.currency ?? booking.paymentCurrency,
      },
    };
  }

  private buildCallbackResponse(
    booking: Booking,
    payment: PaymentTransaction,
    verified: boolean,
  ): BookingFlexPayCallbackResponse {
    return {
      received: true,
      verified,
      bookingId: booking.id,
      bookingPaymentStatus: booking.paymentStatus,
      paymentTransactionId: payment.id,
      paymentStatus: payment.status,
      paymentStatusCode: payment.providerStatusCode,
      message: this.paymentsService.getClientPaymentMessage(payment),
    };
  }

  private logBookingPaymentResponse(
    step: string,
    response: BookingPaymentResponse,
  ): void {
    this.logger.log(
      `${step}: response=${this.paymentsService.formatLogPayload({
        bookingId: response.booking.id,
        bookingStatus: response.booking.status,
        bookingPaymentStatus: response.booking.paymentStatus,
        payment: response.payment,
      })}`,
    );
  }

  private getBookingPaymentMessage(booking: Booking): string | null {
    switch (booking.paymentStatus) {
      case BookingPaymentStatus.NOT_REQUIRED:
        return 'Aucun paiement requis pour ce trajet';
      case BookingPaymentStatus.SUCCEEDED:
        return 'Paiement confirmé avec succès';
      case BookingPaymentStatus.FAILED:
        return 'Le paiement a échoué';
      case BookingPaymentStatus.CANCELLED:
        return 'Le paiement a été annulé';
      case BookingPaymentStatus.INITIATED:
        return 'Paiement initialisé. Vérification en cours';
      case BookingPaymentStatus.PENDING:
      default:
        return 'Paiement en attente de confirmation';
    }
  }

  private buildTripPaymentDescription(booking: Booking): string {
    return `Paiement trajet ${booking.trip.departureLocation} vers ${booking.trip.arrivalLocation} (${booking.numberOfSeats} place(s))`;
  }

  private getBookingFlexPayCallbackUrl(): string {
    const explicitUrl =
      this.configService.get<string>('FLEXPAY_BOOKING_CALLBACK_URL')?.trim() ||
      this.configService.get<string>('FLEXPAY_TRIP_CALLBACK_URL')?.trim();
    if (explicitUrl) {
      return explicitUrl;
    }

    const configuredBaseUrl =
      this.configService.get<string>('FLEXPAY_CALLBACK_BASE_URL')?.trim() ||
      this.configService.get<string>('PUBLIC_API_BASE_URL')?.trim();

    if (configuredBaseUrl) {
      return this.joinUrl(configuredBaseUrl, 'bookings/flexpay/callback');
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
      'bookings/flexpay/callback',
    );
  }

  private joinUrl(...parts: string[]): string {
    return parts
      .map((part, index) =>
        index === 0 ? part.replace(/\/+$/, '') : part.replace(/^\/+|\/+$/g, ''),
      )
      .filter(Boolean)
      .join('/');
  }

  private applySubsidy(
    booking: Booking,
    trip: Trip,
    transaction: BookingPaymentTransaction,
  ) {
    return applyBookingSubsidy(booking, trip, {
      passengerRate: () => this.getFirstTripPassengerPaymentRate(),
      canReserve: (current, grossAmount) =>
        canReserveBookingSubsidy(current, grossAmount, {
          enabled: () => this.isFirstTripSubsidyEnabled(),
          currency: () => this.getTripPaymentCurrency(),
          hasCompletedRide: () => transaction.hasCompletedRide(),
          hasOtherSubsidyReservation: () =>
            transaction.hasOtherSubsidyReservation(),
        }),
    });
  }

  private getTripPaymentCurrency(): string {
    return tripPaymentCurrency(this.configService.get('TRIP_PAYMENT_CURRENCY'));
  }

  private getFirstTripPassengerPaymentRate(): number {
    return subsidyPassengerRate(
      this.configService.get('FIRST_TRIP_PASSENGER_PAYMENT_RATE'),
      (message) => this.logger.warn(message),
    );
  }

  private isFirstTripSubsidyEnabled(): boolean {
    return subsidyEnabled(
      this.configService.get('FIRST_TRIP_SUBSIDY_ENABLED'),
      (message) => this.logger.warn(message),
    );
  }

  private roundMoney(value: number): number {
    return Math.round(Number(value) * 100) / 100;
  }

  private ensurePassengerOwnsBooking(
    booking: Booking,
    passengerId: string,
  ): void {
    if (booking.passengerId !== passengerId) {
      throw new ForbiddenException('Acces refuse');
    }
  }
}
