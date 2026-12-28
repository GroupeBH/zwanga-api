import type { EntityManager } from 'typeorm';

// An offer, including a counteroffer, is not a confirmed driver.
export const searching = `r.status IN ('pending','offers_received') AND r."selectedDriverId" IS NULL
  AND r."tripId" IS NULL AND r."deletedAt" IS NULL AND r."immediateDispatch"
  AND r."departureDateMax" > LOCALTIMESTAMP`;

// Recheck the assignment and staff access just before a delayed browser or mobile push.
export async function rescueSupportPushAllowed(db: Pick<EntityManager, 'query'>,
  notice: { userId: string | null; data: Record<string, unknown> | null }) {
  if (notice.data?.type === 'safety_admin_alert') {
    const [allowed] = await db.query(`SELECT 1 FROM safety_alerts a
      JOIN support_tickets t ON t."userId"=a."userId"
      JOIN users u ON u.id=$1
      WHERE u.role IN ('admin','super_admin') AND u."isActive" AND u.status='active' AND u."deletedAt" IS NULL
        AND a.id=$2 AND t.id=$3 AND t.status='open' AND t."assignedAdminId" IS NULL
        AND a.status='active' AND a.type IN ('emergency','manual_alert')
        AND a."createdAt">now()-interval '10 minutes'`,
    [notice.userId, notice.data.alertId, notice.data.ticketId]);
    return Boolean(allowed);
  }
  if (notice.data?.type !== 'rescue_support_alert') return true;
  const [allowed] = await db.query(`SELECT 1 FROM ride_rescue_offers o
    JOIN trip_requests r ON r.id=o.replacement
    JOIN support_tickets t ON t.id=o."supportTicketId" AND t."userId"=r."passengerId"
    JOIN users u ON u.id=$1
    WHERE u.role IN ('admin','super_admin') AND u."isActive" AND u.status='active' AND u."deletedAt" IS NULL
      AND o.replacement=$2 AND t.id=$3 AND t.status='open' AND t."assignedAdminId" IS NULL
      AND ${searching}`, [notice.userId, notice.data.requestId, notice.data.ticketId]);
  return Boolean(allowed);
}
