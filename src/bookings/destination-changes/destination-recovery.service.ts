import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { BookingsService } from '../bookings.service';
import { releaseDropoffSeats } from '../release-dropoff-seats';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { PassengerTripInterruptionRequest, TripInterruptionReason, TripInterruptionStatus } from '../../trips/entities/trip-interruption.entity';
import { enqueueTransactionalNotification } from '../../notifications/transactional-notification';
import { lockTripBookingCreation } from '../bookable-trip-transaction';
import { BookingDestinationChange } from './booking-destination-change.entity';
import { DestinationRecovery } from './destination-recovery.entity';
import { DestinationRecoveryDto } from './destination-recovery.dto';
import { assertFreshRecoveryPosition, recoveryCanSearch, recoveryPaymentSettled } from './destination-recovery.policy';
import { DestinationExitQuoteRepository } from './typeorm-destination-exit-quote.repository';
import { requireDestinationExitQuote } from './destination-exit-quote.policy';

@Injectable()
export class DestinationRecoveryService {
  constructor(private readonly db: DataSource, private readonly bookings: BookingsService,
    private readonly exitQuotes: DestinationExitQuoteRepository) {}

  private async load(bookingId: string, passengerId: string) {
    const booking = await this.db.manager.findOne(Booking, { where: { id: bookingId, passengerId }, relations: ['trip'] });
    if (!booking) throw new NotFoundException('Réservation introuvable.');
    const change = await this.db.manager.findOne(BookingDestinationChange, { where: { bookingId }, order: { createdAt: 'DESC', id: 'DESC' } });
    if (!change || change.status !== 'rejected') throw new ConflictException('Aucun changement de destination refusé pour cette réservation.');
    return { booking, change };
  }

  async read(bookingId: string, passengerId: string) {
    const { booking, change } = await this.load(bookingId, passengerId);
    const recovery = await this.db.manager.findOne(DestinationRecovery, { where: { changeId: change.id, passengerId } });
    const stop = recovery?.interruptionId ? await this.db.manager.findOne(PassengerTripInterruptionRequest, { where: { id: recovery.interruptionId } }) : null;
    return { changeId: change.id, bookingId, recoveryId: recovery?.id ?? null,
      mode: recovery?.mode ?? null, replacementRequestId: recovery?.replacementRequestId ?? null,
      stopStatus: stop?.status ?? null,
      canSearch: !!recovery && recoveryCanSearch(booking, recovery.mode),
      destination: change.proposedDestination, destinationReference: change.proposedDestinationReference,
      destinationCoordinates: { latitude: change.proposedDestinationPoint.coordinates[1], longitude: change.proposedDestinationPoint.coordinates[0] },
      exited: booking.status === BookingStatus.COMPLETED && !!(booking.droppedOff || booking.droppedOffConfirmedByPassenger),
      amountDue: recoveryPaymentSettled(booking) ? 0 : Number(booking.paymentAmount),
      seats: booking.numberOfSeats,
    };
  }

  async choose(bookingId: string, passengerId: string, dto: DestinationRecoveryDto) {
    const { booking: initial, change: initialChange } = await this.load(bookingId, passengerId);
    if (initialChange.id !== dto.changeId) throw new ConflictException('La demande de destination a changé. Actualisez cet écran.');
    const previous = await this.db.manager.findOne(DestinationRecovery, { where: { changeId: dto.changeId, passengerId } });
    if (previous?.exitedAt || previous?.replacementRequestId || (previous && previous.mode === dto.mode)) return this.read(bookingId, passengerId);
    assertFreshRecoveryPosition(dto.coordinates, dto.observedAt);
    if (dto.mode === 'passenger_exit' && dto.safelyExited !== true) throw new BadRequestException('Confirmez être descendu et en sécurité.');
    // The preview froze server GPS and fare. No routing or repricing at confirmation.
    await this.db.transaction(async manager => {
      await manager.query("SET LOCAL lock_timeout = '3s'");
      await lockTripBookingCreation(manager, initial.tripId);
      const trip = await manager.findOne(Trip, { where: { id: initial.tripId }, lock: { mode: 'pessimistic_write' } });
      const booking = await manager.findOne(Booking, { where: { id: bookingId, passengerId }, lock: { mode: 'pessimistic_write' } });
      const change = await manager.findOne(BookingDestinationChange, { where: { bookingId }, order: { createdAt: 'DESC', id: 'DESC' } });
      if (!booking || !trip) throw new NotFoundException('Réservation introuvable.');
      let recovery = await manager.findOne(DestinationRecovery, { where: { changeId: dto.changeId }, lock: { mode: 'pessimistic_write' } });
      if (recovery?.exitedAt || recovery?.replacementRequestId || (recovery && recovery.mode === dto.mode)) return;
      if (change?.id !== dto.changeId || change.status !== 'rejected') throw new ConflictException('La course a changé. Actualisez cet écran.');
      // The passenger may have used the ordinary early-stop/payment flow before opening this screen.
      // Only link that already-recorded arrival: no new stop, fare, driver confirmation or payment.
      if (dto.mode === 'driver_stop' && booking.status === BookingStatus.COMPLETED &&
          (booking.droppedOff || booking.droppedOffConfirmedByPassenger)) {
        recovery ??= manager.create(DestinationRecovery, { changeId: change.id, bookingId, passengerId, mode: 'driver_stop' });
        await manager.save(DestinationRecovery, recovery);
        return;
      }
      if (trip.status !== TripStatus.ACTIVE ||
          booking.status !== BookingStatus.ACCEPTED || !(booking.pickedUp || booking.pickedUpConfirmedByPassenger) ||
          booking.droppedOff || booking.droppedOffConfirmedByPassenger) throw new ConflictException('La course a changé. Actualisez cet écran.');
      assertFreshRecoveryPosition(dto.coordinates, dto.observedAt);
      booking.trip = trip;
      const quote = dto.mode === 'passenger_exit' ? requireDestinationExitQuote(booking,
        await this.exitQuotes.read(bookingId, passengerId, dto.changeId, manager), dto.changeId, dto.confirmedPassengerAmount) : null;
      recovery ??= manager.create(DestinationRecovery, { changeId: change.id, bookingId, passengerId, mode: dto.mode });
      recovery.mode = dto.mode;
      let interruption = await manager.findOne(PassengerTripInterruptionRequest, { where: { bookingId, status: TripInterruptionStatus.PENDING }, lock: { mode: 'pessimistic_write' } });
      const now = new Date();
      interruption ??= manager.create(PassengerTripInterruptionRequest, { bookingId, tripId: trip.id, passengerId,
        reason: TripInterruptionReason.ROUTE_ISSUE, requestedAt: now,
        note: 'Arrêt demandé après refus du changement de destination.', status: TripInterruptionStatus.PENDING });
      interruption.requestedLocation = { type: 'Point', coordinates: [dto.coordinates.longitude, dto.coordinates.latitude] };
      if (dto.mode === 'passenger_exit') {
        if (!quote) throw new ConflictException('Actualisez le devis de sortie avant de confirmer.');
        // An active paid stop needs closing first; never silently discard its outstanding fee.
        if (booking.activeStopStartedAt) throw new ConflictException('Terminez votre arrêt en cours avant de quitter cette course.');
        if (booking.paymentStatus === 'succeeded' && Number(booking.paymentAmount) > Number(quote?.passengerAmount))
          throw new ConflictException('Ce trajet est déjà payé. Demandez un arrêt au conducteur pour traiter le remboursement du trop-perçu.');
        await this.bookings.applyDriverInterruptionFare(booking, quote, manager);
        // This is a PASSENGER declaration, never a fabricated driver confirmation or payment.
        booking.droppedOff = false;
        booking.droppedOffAt = null;
        booking.dropoffDetectionMethod = 'passenger_destination_rejection_exit';
        booking.passengerCurrentLocation = interruption.requestedLocation;
        booking.passengerLastLocationUpdateAt = new Date(dto.observedAt);
        await manager.save(Booking, booking);
        await releaseDropoffSeats(manager, trip, booking.numberOfSeats);
        interruption.status = TripInterruptionStatus.COMPLETED;
        interruption.completedAt = now;
        interruption.confirmedAt = null;
        interruption.confirmedByDriverId = null;
        interruption.note = 'Le passager déclare être descendu en sécurité après refus de destination. Le montant parcouru reste dû.';
        recovery.exitedAt = now;
      }
      interruption = await manager.save(PassengerTripInterruptionRequest, interruption);
      recovery.interruptionId = interruption.id;
      await manager.save(DestinationRecovery, recovery);
      await enqueueTransactionalNotification(manager, { eventKey: `destination-recovery:${change.id}:${dto.mode}`, userId: trip.driverId,
        title: dto.mode === 'passenger_exit' ? 'Le passager a quitté la course' : 'Arrêt anticipé demandé',
        body: dto.mode === 'passenger_exit' ? 'Le passager déclare être descendu en sécurité. Le règlement de la partie parcourue reste à traiter.'
          : 'Après votre refus de destination, le passager demande un arrêt sécurisé. Confirmez sa dépose.',
        data: { type: dto.mode === 'passenger_exit' ? 'passenger_trip_interruption_confirmed' : 'passenger_trip_interruption_requested',
          bookingId, tripId: trip.id, role: 'driver', passengerDeclaredExit: dto.mode === 'passenger_exit' } });
    });
    await this.bookings.invalidateManualRideCaches(bookingId);
    return this.read(bookingId, passengerId);
  }
}
