import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BookingStatus } from '../entities/booking.entity';
import {
  BookingCancellationRepository,
  CommittedBookingCancellation,
} from '../repositories/booking-cancellation.repository';

@Injectable()
export class CancelBookingService {
  constructor(private readonly cancellations: BookingCancellationRepository) {}

  async executeAsAdmin(bookingId: string, adminId: string): Promise<CommittedBookingCancellation> {
    if (!bookingId || !adminId) throw new NotFoundException('Réservation non trouvée');
    const result = await this.cancellations.cancelAsAdminBeforePickup(bookingId, adminId);
    result.booking.trip = result.trip;
    return result;
  }

  async execute(
    bookingId: string,
    userId: string,
  ): Promise<CommittedBookingCancellation> {
    if (!bookingId || !userId)
      throw new NotFoundException('Réservation non trouvée');
    const context = await this.cancellations.findContext(bookingId);
    if (!context) throw new NotFoundException('Réservation non trouvée');
    if (!context.trip) throw new NotFoundException('Trajet non trouvé');

    const isPassenger = context.passengerId === userId;
    const isDriver = context.trip.driverId === userId;
    if (!isPassenger && !isDriver) throw new ForbiddenException('Accès refusé');
    if (isDriver && context.trip.tripRequestId) {
      throw new BadRequestException(
        'Une réservation liée à une commande de trajet ne peut pas être annulée par le conducteur. Le conducteur peut uniquement arrêter le trajet avant la prise en charge.',
      );
    }
    if (isDriver && context.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(
        'Le conducteur peut annuler uniquement une réservation acceptée',
      );
    }
    if (
      isDriver &&
      (context.pickedUp || context.pickedUpConfirmedByPassenger)
    ) {
      throw new BadRequestException(
        "Impossible d'annuler cette réservation : le passager a déjà embarqué",
      );
    }
    if (
      [
        BookingStatus.COMPLETED,
        BookingStatus.NO_SHOW,
        BookingStatus.BOARDING_UNCERTAIN,
      ].includes(context.status)
    ) {
      throw new BadRequestException(
        "Impossible d'annuler une réservation déjà terminée",
      );
    }

    // The preflight read preserves the public errors and notification relations;
    // it is NOT authority to write. The repository rechecks current state under locks.
    const result = await this.cancellations.cancelBeforePickup(
      bookingId,
      userId,
    );
    result.trip.driver = context.trip.driver;
    result.booking.passenger = context.passenger;
    result.booking.trip = result.trip;
    return result;
  }
}
