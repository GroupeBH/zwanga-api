import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingStatus,
  BookingPaymentStatus,
} from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { assertGuestIdentity, newGuestRecord } from '../../trip-requests/guest-passenger';
import type { CreateBookingDto } from '../dto/booking.dto';
import { BookingCreationRepository } from '../repositories/booking-creation.repository';
import { BookingCreationLocationService } from '../booking-creation-location.service';
import { calculateBookingPaymentAmount } from '../booking-fare.policy';
import {
  applyBookingSubsidy,
  canReserveBookingSubsidy,
  subsidyEnabled,
  subsidyPassengerRate,
  tripPaymentCurrency,
} from '../booking-subsidy.policy';
import { bookingRouteSignature } from '../booking-pickup-route';
import { validateBookingPriceProposal } from '../booking-price-proposal';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import { WalletService } from '../../wallet/wallet.service';
import { TOKEN_VALUE_CDF } from '../../wallet/token-value.policy';

/** All provider calls finish before entering the transaction-scoped domain port. */
@Injectable()
export class CreateBookingService {
  private readonly logger = new Logger(CreateBookingService.name);
  private readonly MAX_SEATS_WITHOUT_APPROVED_KYC = 2;
  constructor(
    private readonly repository: BookingCreationRepository,
    private readonly locations: BookingCreationLocationService,
    private readonly config: ConfigService,
    private readonly walletService: WalletService,
  ) {}
  // Internal scoped override preserves legacy shared-offer transactions, never HTTP-bound.
  async execute(
    passengerId: string,
    createBookingDto: CreateBookingDto,
    repository: BookingCreationRepository = this.repository,
    linkedGuest = false,
  ): Promise<Booking> {
    this.logger.log(
      `Creating booking for passenger ${passengerId} on trip ${createBookingDto.tripId} (${createBookingDto.numberOfSeats} seats)`,
    );

    const guest = newGuestRecord(this.config, createBookingDto.guestPassenger);
    const isGuestRide = linkedGuest || !!guest;
    // Validate numberOfSeats input
    if (!createBookingDto.numberOfSeats || createBookingDto.numberOfSeats < 1) {
      throw new BadRequestException('Le nombre de places doit être au moins 1');
    }

    await this.ensurePassengerKycForExtraSeats(
      createBookingDto.numberOfSeats,
      () => repository.hasApprovedPassengerKyc(passengerId),
    );

    const trip = await repository.findTrip(createBookingDto.tripId);

    if (!trip) {
      this.logger.warn(
        `Booking creation failed: Trip ${createBookingDto.tripId} not found`,
      );
      throw new NotFoundException('Trajet non trouvé');
    }

    if (trip.driverId === passengerId) {
      this.logger.warn(
        `Booking creation failed: Passenger ${passengerId} tried to book own trip ${createBookingDto.tripId}`,
      );
      throw new BadRequestException(
        'Vous ne pouvez pas réserver votre propre trajet',
      );
    }

    assertGuestIdentity({ isGuestRide }, trip.requiresPassengerKyc);
    await this.ensurePassengerKycApprovedForTrip(
      trip,
      () => repository.hasApprovedPassengerKyc(passengerId),
      {
        tripId: trip.id,
        message:
          "Ce trajet exige une vérification d'identité approuvée avant réservation.",
      },
    );

    // Vérifier que le trajet a des places totales définies
    if (trip.totalSeats === null || trip.totalSeats === undefined) {
      this.logger.warn(
        `Booking creation failed: Trip ${createBookingDto.tripId} has no totalSeats defined`,
      );
      throw new BadRequestException(
        "Ce trajet n'a pas de nombre de places défini",
      );
    }

    // Vérifier que availableSeats est défini et valide
    if (trip.availableSeats === null || trip.availableSeats === undefined) {
      this.logger.warn(
        `Booking creation failed: Trip ${createBookingDto.tripId} has no availableSeats defined`,
      );
      throw new BadRequestException(
        "Ce trajet n'a pas de places disponibles définies",
      );
    }

    // Allow booking for PENDING trips OR ACTIVE trips with available seats
    const isPendingTrip = trip.status === TripStatus.PENDING;
    const isActiveTripWithSeats =
      trip.status === TripStatus.ACTIVE && trip.availableSeats > 0;

    if (!isPendingTrip && !isActiveTripWithSeats) {
      this.logger.warn(
        `Booking creation failed: Trip ${createBookingDto.tripId} is not available for booking (status: ${trip.status}, availableSeats: ${trip.availableSeats})`,
      );
      throw new BadRequestException(
        "Ce trajet n'est pas disponible pour la réservation. Seuls les trajets en attente ou les trajets actifs avec des places disponibles peuvent être réservés.",
      );
    }

    // Pending reservations do not consume seats; only accepted seats reduce capacity.
    const effectiveAvailableSeats =
      this.calculateAvailableSeatsFromAcceptedBookings(
        trip,
        trip.bookings ?? [],
      );

    if (effectiveAvailableSeats < createBookingDto.numberOfSeats) {
      this.logger.warn(
        `Booking creation failed: Not enough seats on trip ${createBookingDto.tripId} (requested: ${createBookingDto.numberOfSeats}, available: ${effectiveAvailableSeats}, total: ${trip.totalSeats})`,
      );
      throw new BadRequestException(
        `Pas assez de places disponibles. Disponibles : ${effectiveAvailableSeats}, demandees : ${createBookingDto.numberOfSeats}. Vous pouvez réserver jusqu'à ${effectiveAvailableSeats} place(s).`,
      );
    }

    // Vérification supplémentaire : s'assurer que le nombre de places demandées ne dépasse pas le total
    if (createBookingDto.numberOfSeats > trip.totalSeats) {
      this.logger.warn(
        `Booking creation failed: Requested seats (${createBookingDto.numberOfSeats}) exceed total seats (${trip.totalSeats})`,
      );
      throw new BadRequestException(
        `Le nombre de places demandé (${createBookingDto.numberOfSeats}) dépasse le nombre total de places du véhicule (${trip.totalSeats})`,
      );
    }

    // Check if user already has a pending or accepted booking for this trip
    // For ACTIVE trips, also check ACCEPTED bookings to prevent double booking
    const existingBooking = await repository.findActiveBooking(
      createBookingDto.tripId,
      passengerId,
    );

    if (existingBooking) {
      this.logger.warn(
        `Booking creation failed: Passenger ${passengerId} already has pending or accepted booking for trip ${createBookingDto.tripId}`,
      );
      throw new BadRequestException(
        'Vous avez déjà une réservation en attente ou acceptée pour ce trajet',
      );
    }

    const {
      passengerOrigin,
      passengerOriginPoint,
      passengerDestination,
      passengerDestinationPoint,
      validatedRouteSignature,
    } = await this.locations.resolve(trip, createBookingDto);

    const proposedPricePerSeat = validateBookingPriceProposal(
      createBookingDto.proposedPricePerSeat,
      trip,
      createBookingDto.numberOfSeats,
    );
    if (repository.preAccepted && proposedPricePerSeat !== null) {
      throw new BadRequestException(
        'Cette réservation utilise déjà le tarif convenu pour la demande.',
      );
    }
    const grossPaymentAmount = calculateBookingPaymentAmount(
      trip,
      createBookingDto.numberOfSeats,
    );
    const paymentCurrency = tripPaymentCurrency(
      this.config.get('TRIP_PAYMENT_CURRENCY'),
    );
    const paymentMode = createBookingDto.paymentMode ?? TripPaymentMode.CASH;
    if (
      grossPaymentAmount > 0 &&
      trip.acceptedPaymentModes &&
      !trip.acceptedPaymentModes.includes(paymentMode)
    ) {
      throw new BadRequestException({
        code: 'TRIP_PAYMENT_MODE_UNAVAILABLE',
        message:
          'Ce mode de paiement n’est pas accepté sur ce trajet. Choisissez un mode proposé.',
      });
    }

    const booking = repository.newBooking({
      ...(isGuestRide && { isGuestRide: true }),
      ...(guest && { guestPassenger: guest }),
      tripId: createBookingDto.tripId,
      passengerId,
      numberOfSeats: createBookingDto.numberOfSeats,
      passengerOrigin: passengerOrigin || null,
      passengerOriginReference:
        createBookingDto.passengerOriginReference?.trim() || null,
      passengerOriginPoint,
      passengerDestination: passengerDestination || null,
      passengerDestinationReference:
        createBookingDto.passengerDestinationReference?.trim() || null,
      passengerDestinationPoint,
      paymentStatus:
        grossPaymentAmount > 0 &&
        [TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS].includes(
          paymentMode,
        )
          ? BookingPaymentStatus.PENDING
          : BookingPaymentStatus.NOT_REQUIRED,
      paymentAmount: grossPaymentAmount,
      grossPaymentAmount,
      proposedPricePerSeat,
      paymentCurrency,
      paymentMode,
      cashCommissionTokenValue:
        paymentCurrency === 'CDF'
          ? TOKEN_VALUE_CDF
          : this.walletService.convertPointsToMoney(1, paymentCurrency),
    });

    await applyBookingSubsidy(booking, trip, {
      canReserve: (current, gross) =>
        canReserveBookingSubsidy(current, gross, {
          enabled: () =>
            subsidyEnabled(
              this.config.get('FIRST_TRIP_SUBSIDY_ENABLED'),
              (message) => this.logger.warn(message),
            ),
          currency: () => paymentCurrency,
          hasCompletedRide: () => repository.hasCompletedRide(current),
          hasOtherSubsidyReservation: () =>
            repository.hasOtherSubsidyReservation(current),
        }),
      passengerRate: () =>
        subsidyPassengerRate(
          this.config.get('FIRST_TRIP_PASSENGER_PAYMENT_RATE'),
          (message) => this.logger.warn(message),
        ),
    });
    return repository.withBookableTrip(
      trip,
      passengerId,
      booking.numberOfSeats,
      async (transaction) => {
        const currentTrip = transaction.trip;
        assertGuestIdentity({ isGuestRide }, currentTrip.requiresPassengerKyc);
        if (bookingRouteSignature(currentTrip) !== validatedRouteSignature) {
          throw new BadRequestException(
            'L’itinéraire a changé. Actualisez le trajet avant de réserver.',
          );
        }
        if (
          Number(currentTrip.pricePerSeat) !== Number(trip.pricePerSeat) ||
          (grossPaymentAmount > 0 &&
            currentTrip.acceptedPaymentModes &&
            !currentTrip.acceptedPaymentModes.includes(paymentMode))
        ) {
          throw new BadRequestException(
            'Ce trajet a changé. Actualisez-le avant de réserver.',
          );
        }
        if (await transaction.hasActiveBooking())
          throw new BadRequestException(
            'Vous avez déjà une réservation en attente ou acceptée pour ce trajet',
          );
        if (repository.preAccepted) {
          await transaction.validateSelection();
          await this.ensurePassengerKycApprovedForTrip(
            currentTrip,
            () => transaction.hasApprovedPassengerKyc(),
            {
              tripId: currentTrip.id,
              message: 'Ce trajet exige une identité vérifiée.',
            },
          );
          await this.ensurePassengerKycForExtraSeats(
            booking.numberOfSeats,
            () => transaction.hasApprovedPassengerKyc(),
          );
          const acceptedSeats = await transaction.acceptedSeatCount();
          if (
            currentTrip.totalSeats == null ||
            acceptedSeats + booking.numberOfSeats > currentTrip.totalSeats
          )
            throw new BadRequestException('Les places disponibles ont changé.');
          booking.status = BookingStatus.ACCEPTED;
          booking.acceptedAt = new Date();
          await transaction.setAvailableSeats(
            currentTrip.totalSeats - acceptedSeats - booking.numberOfSeats,
          );
        }
        const saved = await transaction.saveBooking(booking);
        // A TypeORM insert returns the supplied fields even for select:false columns.
        delete saved.guestPassenger;
        await transaction.selected(saved);
        return saved;
      },
    );
  }
  private calculateAvailableSeatsFromAcceptedBookings(
    trip: Pick<Trip, 'totalSeats' | 'availableSeats'>,
    bookings: Array<Pick<Booking, 'status' | 'numberOfSeats'>>,
  ): number {
    if (trip.totalSeats === null || trip.totalSeats === undefined) {
      return Math.max(0, trip.availableSeats ?? 0);
    }

    const acceptedSeats = bookings
      .filter((booking) => booking.status === BookingStatus.ACCEPTED)
      .reduce((sum, booking) => sum + Number(booking.numberOfSeats ?? 0), 0);

    return Math.max(0, trip.totalSeats - acceptedSeats);
  }

  private async ensurePassengerKycForExtraSeats(
    numberOfSeats: number,
    hasApprovedKyc: () => Promise<boolean>,
  ): Promise<void> {
    if (numberOfSeats <= this.MAX_SEATS_WITHOUT_APPROVED_KYC) {
      return;
    }

    if (await hasApprovedKyc()) {
      return;
    }

    throw new BadRequestException({
      error: 'Vérification d’identité du passager requise',
      code: 'PASSENGER_KYC_REQUIRED',
      message: `Pour réserver plus de ${this.MAX_SEATS_WITHOUT_APPROVED_KYC} places, votre identité doit être vérifiée.`,
      action: 'complete_kyc',
      reason: 'extra_seats',
      maximumSeatsWithoutKyc: this.MAX_SEATS_WITHOUT_APPROVED_KYC,
    });
  }

  private async ensurePassengerKycApprovedForTrip(
    trip: Pick<Trip, 'id' | 'requiresPassengerKyc'> | null | undefined,
    hasApprovedKyc: () => Promise<boolean>,
    context: { tripId: string; bookingId?: string; message: string },
  ): Promise<void> {
    if (!trip?.requiresPassengerKyc) {
      return;
    }

    if (await hasApprovedKyc()) {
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
}
