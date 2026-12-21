import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { assertGuestIdentity } from '../../trip-requests/guest-passenger';
import type { UpdateBookingStatusDto } from '../dto/booking.dto';
import { acceptedBookingProposalTotal } from '../booking-price-proposal';
import { releaseFirstTripSubsidyReservation } from '../booking-fare.policy';
import {
  applyBookingSubsidy,
  canReserveBookingSubsidy,
  subsidyEnabled,
  subsidyPassengerRate,
  tripPaymentCurrency,
} from '../booking-subsidy.policy';
import {
  BookingDecisionRepository,
  BookingDecisionTransaction,
} from '../repositories/booking-decision.repository';

/** State changes only. Refunds, settlement and cache invalidation stay post-commit. */
@Injectable()
export class ChangeBookingStatusService {
  private readonly logger = new Logger(ChangeBookingStatusService.name);
  constructor(
    private readonly decisions: BookingDecisionRepository,
    private readonly config: ConfigService,
  ) {}

  async execute(
    bookingId: string,
    driverId: string,
    updateStatusDto: UpdateBookingStatusDto,
    invitationOnly = false,
  ): Promise<Booking> {
    if (!bookingId || !driverId)
      throw new NotFoundException('Réservation non trouvée');
    return this.decisions.withLockedBooking(bookingId, async (transaction) => {
      const { booking, trip } = transaction;
      if (trip.driverId !== driverId) {
        this.logger.warn(
          `Booking status update failed: Driver ${driverId} tried to update booking ${bookingId} (owner: ${trip.driverId})`,
        );
        throw new BadRequestException(
          'Seul le conducteur du trajet peut modifier le statut de la réservation',
        );
      }

      const oldStatus = booking.status;
      const nextStatus = updateStatusDto.status;

      if (oldStatus === nextStatus) {
        return booking;
      }

      const proposedTotal =
        nextStatus === BookingStatus.ACCEPTED
          ? acceptedBookingProposalTotal(
              booking,
              updateStatusDto.acceptedPricePerSeat,
            )
          : null;

      if (invitationOnly) {
        if (oldStatus !== BookingStatus.PENDING || trip.tripRequestId) {
          throw new BadRequestException(
            'Cette réservation a déjà été traitée. Actualisez les détails du trajet.',
          );
        }
      }
      // All entry points (screen, navigation and native actions) share the same
      // durable event. A rollback removes both decision and notification.
      if (
        !trip.tripRequestId &&
        [BookingStatus.ACCEPTED, BookingStatus.REJECTED].includes(nextStatus)
      ) {
        await transaction.enqueueResponse({
          eventKey: `booking-response:${booking.id}:${nextStatus}`,
          userId: booking.passengerId,
          title:
            nextStatus === BookingStatus.ACCEPTED
              ? 'Réservation acceptée'
              : 'Réservation refusée',
          body: 'Le conducteur a répondu à votre réservation. Consultez les détails dans l’application.',
          data: {
            type: 'booking_response',
            bookingId: booking.id,
            tripId: trip.id,
            role: 'passenger',
            status: nextStatus,
          },
        });
      }

      if (
        [
          BookingStatus.CANCELLED,
          BookingStatus.REJECTED,
          BookingStatus.NO_SHOW,
          BookingStatus.BOARDING_UNCERTAIN,
          BookingStatus.EXPIRED,
        ].includes(oldStatus)
      ) {
        throw new BadRequestException(
          `Impossible de modifier une réservation ${oldStatus}`,
        );
      }

      switch (nextStatus) {
        case BookingStatus.ACCEPTED: {
          if (oldStatus !== BookingStatus.PENDING) {
            throw new BadRequestException(
              'Seule une réservation en attente peut être acceptée',
            );
          }
          if (![TripStatus.PENDING, TripStatus.ACTIVE].includes(trip.status)) {
            throw new BadRequestException(
              "Ce trajet n'est plus disponible pour accepter une réservation",
            );
          }
          assertGuestIdentity(booking, trip.requiresPassengerKyc);
          await this.ensurePassengerKycApprovedForTrip(transaction);
          if (trip.totalSeats === null || trip.totalSeats === undefined) {
            throw new BadRequestException(
              "Ce trajet n'a pas de nombre de places defini",
            );
          }

          const acceptedSeats = await transaction.acceptedSeatCount(true);
          const seatsAfterAcceptance = acceptedSeats + booking.numberOfSeats;

          if (seatsAfterAcceptance > trip.totalSeats) {
            throw new BadRequestException(
              `Pas assez de places disponibles. Disponibles : ${Math.max(
                0,
                trip.totalSeats - acceptedSeats,
              )}, demandees : ${booking.numberOfSeats}.`,
            );
          }

          if (proposedTotal !== null) {
            booking.grossPaymentAmount = proposedTotal;
            await this.applySubsidy(transaction);
          }
          booking.status = BookingStatus.ACCEPTED;
          booking.acceptedAt = booking.acceptedAt ?? new Date();
          booking.cancelledAt = null;
          booking.rejectionReason = null;
          trip.availableSeats = Math.max(
            0,
            trip.totalSeats - seatsAfterAcceptance,
          );

          await transaction.saveTrip();
          return transaction.saveBooking();
        }

        case BookingStatus.REJECTED: {
          if (trip.tripRequestId) {
            throw new BadRequestException(
              'Une réservation liée à une commande de trajet ne peut pas être rejetée par le conducteur. Le conducteur peut uniquement arrêter le trajet avant la prise en charge.',
            );
          }

          if (
            ![BookingStatus.PENDING, BookingStatus.ACCEPTED].includes(oldStatus)
          ) {
            throw new BadRequestException(
              'Seule une réservation en attente ou acceptée peut être rejetée',
            );
          }
          if (!updateStatusDto.rejectionReason?.trim()) {
            this.logger.warn(
              `Driver ${driverId} tried to reject booking ${bookingId} without reason`,
            );
            throw new BadRequestException(
              "Un motif de refus est requis lors du rejet d'une réservation",
            );
          }

          booking.status = BookingStatus.REJECTED;
          booking.rejectionReason = updateStatusDto.rejectionReason.trim();
          booking.acceptedAt = null;
          releaseFirstTripSubsidyReservation(booking, trip);
          const savedBooking = await transaction.saveBooking();
          await this.recalculateAvailableSeats(transaction);
          return savedBooking;
        }

        case BookingStatus.CANCELLED: {
          if (trip.tripRequestId) {
            throw new BadRequestException(
              'Une réservation liée à une commande de trajet ne peut pas être annulée par le conducteur. Le conducteur peut uniquement arrêter le trajet avant la prise en charge.',
            );
          }

          if (
            ![BookingStatus.PENDING, BookingStatus.ACCEPTED].includes(oldStatus)
          ) {
            throw new BadRequestException(
              'Seule une réservation en attente ou acceptée peut être annulée',
            );
          }

          booking.status = BookingStatus.CANCELLED;
          booking.cancelledAt = new Date();
          releaseFirstTripSubsidyReservation(booking, trip);
          const savedBooking = await transaction.saveBooking();
          await this.recalculateAvailableSeats(transaction);
          return savedBooking;
        }

        case BookingStatus.COMPLETED: {
          if (oldStatus !== BookingStatus.ACCEPTED) {
            throw new BadRequestException(
              'Seule une réservation acceptée peut être terminée',
            );
          }
          if (
            !Boolean(
              booking.pickedUp ||
              booking.pickedUpConfirmedByPassenger ||
              booking.pickedUpAt ||
              booking.pickedUpConfirmedAt,
            )
          ) {
            throw new BadRequestException(
              'La prise en charge doit être détectée avant de terminer la réservation',
            );
          }

          const now = new Date();
          booking.pickedUp = true;
          booking.pickedUpAt = booking.pickedUpAt ?? now;
          booking.pickedUpConfirmedByPassenger = true;
          booking.pickedUpConfirmedAt = booking.pickedUpConfirmedAt ?? now;
          booking.droppedOff = true;
          booking.droppedOffAt = booking.droppedOffAt ?? now;
          booking.droppedOffConfirmedByPassenger = true;
          booking.droppedOffConfirmedAt = booking.droppedOffConfirmedAt ?? now;
          booking.status = BookingStatus.COMPLETED;
          const savedBooking = await transaction.saveBooking();
          await this.recalculateAvailableSeats(transaction);
          return savedBooking;
        }

        default:
          throw new BadRequestException(
            `Transition de réservation non autorisée vers ${nextStatus}`,
          );
      }
    });
  }

  private async ensurePassengerKycApprovedForTrip(
    transaction: BookingDecisionTransaction,
  ): Promise<void> {
    const { booking, trip } = transaction;
    if (
      !trip.requiresPassengerKyc ||
      (await transaction.hasApprovedPassengerKyc())
    )
      return;
    throw new BadRequestException({
      error: 'Vérification d’identité du passager requise',
      code: 'PASSENGER_KYC_REQUIRED',
      message:
        "Ce trajet exige une vérification d'identité approuvée avant acceptation.",
      action: 'complete_kyc',
      tripId: trip.id,
      bookingId: booking.id,
    });
  }

  private async recalculateAvailableSeats(
    transaction: BookingDecisionTransaction,
  ): Promise<void> {
    const { trip } = transaction;
    if (trip.totalSeats === null || trip.totalSeats === undefined) return;
    const availableSeats = Math.max(
      0,
      trip.totalSeats - (await transaction.acceptedSeatCount()),
    );
    // The trip is already locked; no second SELECT or independent transaction.
    if (trip.availableSeats !== availableSeats)
      await transaction.setAvailableSeats(availableSeats);
  }

  private applySubsidy(transaction: BookingDecisionTransaction) {
    return applyBookingSubsidy(transaction.booking, transaction.trip, {
      canReserve: (booking, grossAmount) =>
        canReserveBookingSubsidy(booking, grossAmount, {
          enabled: () =>
            subsidyEnabled(
              this.config.get('FIRST_TRIP_SUBSIDY_ENABLED'),
              (message) => this.logger.warn(message),
            ),
          currency: () =>
            tripPaymentCurrency(this.config.get('TRIP_PAYMENT_CURRENCY')),
          hasCompletedRide: () => transaction.hasCompletedRide(),
          hasOtherSubsidyReservation: () =>
            transaction.hasOtherSubsidyReservation(),
        }),
      passengerRate: () =>
        subsidyPassengerRate(
          this.config.get('FIRST_TRIP_PASSENGER_PAYMENT_RATE'),
          (message) => this.logger.warn(message),
        ),
    });
  }
}
