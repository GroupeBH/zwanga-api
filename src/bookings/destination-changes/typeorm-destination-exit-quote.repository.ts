import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { lockTripBookingCreation } from '../bookable-trip-transaction';
import { passengerInterruptionFareRevision, PassengerInterruptionEvidence } from '../passenger-interruption-evidence';
import { BookingDestinationChange } from './booking-destination-change.entity';
import { DestinationExitFare, DestinationExitQuote } from './destination-exit-quote.entity';
import { DESTINATION_EXIT_QUOTE_TTL_MS } from './destination-exit-quote.policy';

@Injectable()
export class DestinationExitQuoteRepository {
  constructor(private readonly db: DataSource) {}

  latestChange(bookingId: string, manager = this.db.manager) {
    return manager.findOne(BookingDestinationChange, { where: { bookingId }, order: { createdAt: 'DESC', id: 'DESC' } });
  }

  read(bookingId: string, passengerId: string, changeId: string, manager: EntityManager) {
    return manager.findOne(DestinationExitQuote, { where: { bookingId, passengerId, changeId } });
  }

  /** No routing or provider calls inside this bounded transaction. */
  async save(bookingId: string, passengerId: string, changeId: string,
    prepared: { quote: DestinationExitFare; evidence: PassengerInterruptionEvidence }, issuedAt: Date) {
    const initial = await this.db.manager.findOneBy(Booking, { id: bookingId, passengerId });
    if (!initial) throw new NotFoundException('Réservation introuvable.');
    return this.db.transaction(async manager => {
      await manager.query("SET LOCAL lock_timeout = '3s'");
      await lockTripBookingCreation(manager, initial.tripId);
      const trip = await manager.findOne(Trip, { where: { id: initial.tripId }, lock: { mode: 'pessimistic_write' } });
      const booking = await manager.findOne(Booking, { where: { id: bookingId, passengerId }, lock: { mode: 'pessimistic_write' } });
      const change = await this.latestChange(bookingId, manager);
      const now = Date.now();
      if (!booking || !trip || trip.status !== TripStatus.ACTIVE || booking.status !== BookingStatus.ACCEPTED ||
          !(booking.pickedUp || booking.pickedUpConfirmedByPassenger) || booking.droppedOff || booking.droppedOffConfirmedByPassenger ||
          change?.id !== changeId || change.status !== 'rejected' ||
          now - issuedAt.getTime() >= DESTINATION_EXIT_QUOTE_TTL_MS) {
        throw new ConflictException('La course a changé ou le devis a expiré. Actualisez cet écran.');
      }
      booking.trip = trip;
      if (prepared.evidence.fareRevision !== passengerInterruptionFareRevision(booking))
        throw new ConflictException('Le tarif ou la destination a changé. Actualisez l’estimation.');
      const existing = await this.read(bookingId, passengerId, changeId, manager);
      // Retries and parallel previews must not extend the validity of an earlier cheap quote.
      if (existing && existing.expiresAt.getTime() > now &&
          existing.evidence.fareRevision === prepared.evidence.fareRevision) return existing;
      return manager.save(DestinationExitQuote, manager.create(DestinationExitQuote, {
        bookingId, passengerId, changeId, fare: prepared.quote, evidence: prepared.evidence,
        issuedAt, expiresAt: new Date(issuedAt.getTime() + DESTINATION_EXIT_QUOTE_TTL_MS),
      }));
    });
  }
}
