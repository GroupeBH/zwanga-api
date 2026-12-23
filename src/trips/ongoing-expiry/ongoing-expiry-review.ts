import type { EntityManager } from 'typeorm';
import { enqueueTransactionalNotifications } from '../../notifications/transactional-notification';
import type { OngoingExpiryCandidate } from './ongoing-trip-expiry.policy';

/** Caller holds the trip gate, trip and ALL booking locks. Never release a
 * passenger's payment or a boarded driver's cash reservation by expiring it. */
export async function deferUnsafeOngoingExpiry(
  manager: EntityManager,
  candidate: OngoingExpiryCandidate,
  now: Date,
): Promise<boolean> {
  const passengers: { passengerId: string }[] = await manager.query(
    `SELECT "passengerId" FROM bookings WHERE "tripId"=$1
      AND status IN ('pending','accepted','boarding_uncertain')
      AND "droppedOff"=false AND "droppedOffAt" IS NULL
      AND "droppedOffConfirmedByPassenger"=false AND "droppedOffConfirmedAt" IS NULL
      AND ("paymentStatus" IS NULL OR "paymentStatus" NOT IN ('pending','not_required','failed','cancelled')
        OR ("paymentMode"='electronic' AND COALESCE("paymentAmount",0)>0)
        OR "paymentTransactionId" IS NOT NULL OR "paymentReference" IS NOT NULL
        OR "mixedPaymentAt" IS NOT NULL OR COALESCE("mixedTokenAmount",0)>0
        OR "cashReceivedAt" IS NOT NULL
        OR "pickedUp" OR "pickedUpAt" IS NOT NULL
        OR "pickedUpConfirmedByPassenger" OR "pickedUpConfirmedAt" IS NOT NULL)`,
    [candidate.id],
  );
  if (!passengers.length) return false;
  await manager.query(
    `UPDATE trips SET "ongoingExpiryNextCheckAt"=$2,"ongoingExpiryLease"=NULL WHERE id=$1`,
    [candidate.id, new Date(now.getTime() + 60 * 60_000)],
  );
  const recipients = [
    ...new Set([candidate.driverId, ...passengers.map((p) => p.passengerId)]),
  ];
  for (let offset = 0; offset < recipients.length; offset += 100) {
    await enqueueTransactionalNotifications(
      manager,
      recipients.slice(offset, offset + 100).map((userId) => ({
        userId,
        eventKey: `trip-expiry-review:v1:${candidate.id}:${userId}`,
        title: 'Trajet à vérifier',
        body: 'Ce trajet reste ouvert car un embarquement ou un paiement doit être vérifié. Contactez le support pour régulariser la situation. Aucune arrivée ni aucun remboursement automatique n’a été validé.',
        data: { type: 'trip_expiry_review_required', tripId: candidate.id },
      })),
    );
  }
  return true;
}
