import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { TripRequest } from './entities/trip-request.entity';

export type RescueCommit = { bookingId: string; quoteId: string; driverId: string };

/** Lock the single offer in the same transaction that publishes the replacement. */
export async function saveRescue(manager: EntityManager, owner: string, commit: RescueCommit, draft: TripRequest) {
  const [offer] = await manager.query(`SELECT o.*, o."expiresAt">now() AS valid FROM ride_rescue_offers o
    JOIN bookings b ON b.id=o."bookingId"
    WHERE b.id=$1 AND b."passengerId"=$2 AND b.status='completed' AND b."droppedOff" AND b."interruptionFareLocked"
    FOR UPDATE OF o`, [commit.bookingId, owner]);
  if (!offer || offer.quoteId !== commit.quoteId)
    throw new ConflictException('Le prix a changé. Vérifiez le nouveau montant.');
  if (offer.replacement) {
    const existing = await manager.findOne(TripRequest, { where: { id: offer.replacement, passengerId: owner } });
    if (!existing) throw new ConflictException('La recherche a déjà été créée.');
    return { saved: existing, replay: true };
  }
  if (!offer.valid || Number(offer.price) !== Number(draft.maxPricePerSeat) || !draft.immediateDispatch || draft.targetDriverId)
    throw new ConflictException('Offre expirée. Actualisez le prix avant de confirmer.');
  const saved = await manager.save(TripRequest, draft);
  await manager.query(`INSERT INTO trip_request_driver_refusals ("driverId","requestId",reason)
    VALUES ($1,$2,'emergency_replacement') ON CONFLICT ("driverId","requestId") DO NOTHING`, [commit.driverId, saved.id]);
  await manager.query(`UPDATE ride_rescue_offers SET replacement=$2, "supportDueAt"=now()+interval '3 minutes'
    WHERE "bookingId"=$1`, [commit.bookingId, saved.id]);
  return { saved, replay: false };
}
