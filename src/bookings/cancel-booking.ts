import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager, Repository } from 'typeorm';
import { Booking, BookingStatus } from './entities/booking.entity';
import { Trip } from '../trips/entities/trip.entity';
import { User, UserRole } from '../users/entities/user.entity';
import { assertAccountAvailable } from '../users/account-availability';
import { enqueueTransactionalNotifications } from '../notifications/transactional-notification';
import { adminBookingCancellationNotifications } from './admin-booking-cancellation-notifications';

export function assertBookingCanBeCancelled(
  booking: Booking,
  trip: Trip,
  userId: string,
): void {
  const driver = trip.driverId === userId;
  if (!driver && booking.passengerId !== userId)
    throw new ForbiddenException('Accès refusé');
  if (driver && trip.tripRequestId)
    throw new BadRequestException(
      'Le conducteur doit arrêter la commande avant la prise en charge.',
    );
  assertBookingCancellationState(booking);
  if (driver && booking.status !== BookingStatus.ACCEPTED)
    throw new BadRequestException('Cette réservation ne peut plus être annulée');
}

/** Shared safety rule: even an administrator cannot erase a boarding/deposit. */
export function assertBookingCancellationState(booking: Booking): void {
  if (
    booking.pickedUp ||
    booking.pickedUpAt ||
    booking.pickedUpConfirmedByPassenger ||
    booking.pickedUpConfirmedAt ||
    booking.droppedOff ||
    booking.droppedOffAt ||
    booking.droppedOffConfirmedByPassenger ||
    booking.droppedOffConfirmedAt ||
    booking.rideDeclarations?.pickup?.driver ||
    booking.rideDeclarations?.pickup?.passenger ||
    booking.rideDeclarations?.dropoff?.driver ||
    booking.rideDeclarations?.dropoff?.passenger
  ) {
    throw new BadRequestException({
      code: 'BOOKING_ALREADY_BOARDED',
      message:
        'Impossible d’annuler après une déclaration d’embarquement. Utilisez la demande d’interruption ou contactez l’assistance.',
    });
  }
  if (
    ![BookingStatus.PENDING, BookingStatus.ACCEPTED].includes(booking.status)
  ) {
    throw new BadRequestException(
      'Cette réservation ne peut plus être annulée',
    );
  }
}

/** UI hint only; commands always recheck hidden declarations under locks. */
export function canCancelBookingBeforePickup(booking: Booking): boolean {
  try { assertBookingCancellationState(booking); return true; }
  catch { return false; }
}

/** Same trip -> booking order as declarations; no HTTP or refund while holding locks. */
export async function cancelBookingBeforePickup(
  repository: Repository<Booking>,
  id: string,
  userId: string,
  releaseSubsidy: (booking: Booking, trip: Trip) => void,
) {
  return commitCancellation(repository, id, releaseSubsidy, (_manager, booking, trip) => {
    assertBookingCanBeCancelled(booking, trip, userId);
  });
}

/** Explicit admin entry point; never exposed through passenger cancellation DTOs. */
export async function cancelBookingAsAdminBeforePickup(
  repository: Repository<Booking>,
  id: string,
  adminId: string,
  releaseSubsidy: (booking: Booking, trip: Trip) => void,
) {
  return commitCancellation(repository, id, releaseSubsidy, async (manager, booking) => {
    const admin = await manager.findOne(User, {
      where: { id: adminId },
      select: { id: true, role: true, isActive: true, status: true, deletedAt: true },
    });
    if (!admin || admin.deletedAt || ![UserRole.ADMIN, UserRole.SUPER_ADMIN].includes(admin.role))
      throw new ForbiddenException('Action réservée aux administrateurs');
    assertAccountAvailable(admin);
    assertBookingCancellationState(booking);
  }, async (manager, booking, trip) => {
    // Durable inbox + retryable push, including users without a current device token.
    // Failure here rolls back cancellation. No network I/O under business locks.
    await enqueueTransactionalNotifications(manager,
      adminBookingCancellationNotifications(booking, trip, adminId));
  });
}

async function commitCancellation(
  repository: Repository<Booking>,
  id: string,
  releaseSubsidy: (booking: Booking, trip: Trip) => void,
  authorize: (manager: EntityManager, booking: Booking, trip: Trip) => void | Promise<void>,
  enqueue?: (manager: EntityManager, booking: Booking, trip: Trip) => Promise<void>,
) {
  const identity = await repository.findOne({
    where: { id },
    select: { id: true, tripId: true },
  });
  if (!identity) throw new NotFoundException('Réservation non trouvée');
  return repository.manager.transaction(async (manager) => {
    const trip = await manager.findOne(Trip, {
      where: { id: identity.tripId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!trip) throw new NotFoundException('Trajet non trouvé');
    const booking = await manager
      .getRepository(Booking)
      .createQueryBuilder('booking')
      .addSelect('booking.rideDeclarations')
      .where('booking.id = :id AND booking.tripId = :tripId', {
        id,
        tripId: trip.id,
      })
      .setLock('pessimistic_write')
      .getOne();
    if (!booking) throw new NotFoundException('Réservation non trouvée');
    await authorize(manager, booking, trip);
    const oldStatus = booking.status;
    booking.status = BookingStatus.CANCELLED;
    booking.cancelledAt = new Date();
    releaseSubsidy(booking, trip);
    await manager.save(Booking, booking);
    await enqueue?.(manager, booking, trip);
    return { booking, trip, oldStatus };
  });
}
