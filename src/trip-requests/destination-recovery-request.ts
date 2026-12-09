import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { Booking } from '../bookings/entities/booking.entity';
import { BookingDestinationChange } from '../bookings/destination-changes/booking-destination-change.entity';
import { DestinationRecovery } from '../bookings/destination-changes/destination-recovery.entity';
import { assertFreshRecoveryPosition, assertRecoverySearchReady } from '../bookings/destination-changes/destination-recovery.policy';
import type { CreateTripRequestDto } from './dto/trip-request.dto';
import { TripRequest } from './entities/trip-request.entity';

/** Called INSIDE request creation: link + old-driver exclusion commit before dispatch can see it. */
export async function saveDestinationRecoveryRequest(manager: EntityManager, passengerId: string, dto: CreateTripRequestDto, request: TripRequest) {
  const recovery = await manager.findOne(DestinationRecovery, { where: { id: dto.destinationRecoveryId, passengerId }, lock: { mode: 'pessimistic_write' } });
  if (!recovery) throw new NotFoundException('Reprise de course introuvable.');
  if (recovery.replacementRequestId) {
    const existing = await manager.findOne(TripRequest, { where: { id: recovery.replacementRequestId, passengerId } });
    if (!existing) throw new ConflictException('La nouvelle recherche a déjà été créée. Consultez vos commandes.');
    return existing;
  }
  const booking = await manager.findOne(Booking, { where: { id: recovery.bookingId, passengerId } });
  const change = await manager.findOne(BookingDestinationChange, { where: { id: recovery.changeId, passengerId } });
  if (!booking || !change || change.status !== 'rejected') throw new ConflictException('La course d’origine a changé.');
  assertRecoverySearchReady(booking, recovery.mode);
  const departure = request.departurePoint?.coordinates;
  if (!departure) throw new BadRequestException('Votre position actuelle est requise.');
  assertFreshRecoveryPosition({ longitude: departure[0], latitude: departure[1] }, dto.pickupObservedAt ?? '');
  if (!dto.immediateDispatch || dto.targetDriverId) throw new BadRequestException('Cette recherche doit être immédiate et ouverte aux autres conducteurs.');
  if (!request.arrivalPoint?.coordinates.every((v, i) => Math.abs(v - change.proposedDestinationPoint.coordinates[i]) < 0.00001))
    throw new BadRequestException('Conservez la nouvelle destination demandée pour cette reprise.');
  const saved = await manager.save(TripRequest, request);
  await manager.query(`INSERT INTO trip_request_driver_refusals ("driverId", "requestId", reason)
    VALUES ($1, $2, $3) ON CONFLICT ("driverId", "requestId") DO NOTHING`,
    [change.driverId, saved.id, 'passenger_destination_rejected']);
  recovery.replacementRequestId = saved.id;
  await manager.save(DestinationRecovery, recovery);
  return saved;
}
