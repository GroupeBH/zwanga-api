import type { EntityManager } from 'typeorm';

/** Durable notifications in the request transaction; no provider call before commit. */
export async function notifyFieldRequestCreated(
  manager: EntityManager,
  request: { id: string; kind: string },
  organizationId: string,
  agentName: string,
) {
  const title =
    request.kind === 'REFERRAL_CLAIM'
      ? 'Filleul réclamé'
      : 'Correction de carte demandée';
  const body = `${agentName} a envoyé une demande à examiner.`;
  await manager.query(
    `INSERT INTO notifications ("eventKey","userId","fcmToken",title,body,data,status,"isAutomatic")
    SELECT 'field-request:'||$1||':created:'||u.id,u.id,'',$2,$3,
      jsonb_build_object('type','field_request_created','requestId',$1::text,'organizationId',$4::text,'kind',$5::text),'pending',false
    FROM users u WHERE u.role IN ('admin','super_admin') AND u."isActive"=true AND u.status='active'
    ON CONFLICT ("eventKey") DO NOTHING`,
    [request.id, title, body, organizationId, request.kind],
  );
}

export async function notifyFieldRequestReviewed(
  manager: EntityManager,
  request: { id: string; memberId: string; kind: string },
  organizationId: string,
  status: string,
  note: string,
) {
  await manager.query(
    `INSERT INTO notifications ("eventKey","userId","fcmToken",title,body,data,status,"isAutomatic")
    SELECT 'field-request:'||$1||':reviewed',m."userId",'',$2,$3,
      jsonb_build_object('type','field_request_reviewed','requestId',$1::text,'organizationId',$4::text,'kind',$5::text,'decision',$6::text),'pending',false
    FROM partner_members m WHERE m.id=$7 ON CONFLICT ("eventKey") DO NOTHING`,
    [
      request.id,
      status === 'APPROVED'
        ? 'Votre demande a été acceptée'
        : 'Votre demande a été refusée',
      note,
      organizationId,
      request.kind,
      status,
      request.memberId,
    ],
  );
}

export async function fieldRequestPushAllowed(
  manager: Pick<EntityManager, 'query'>,
  notification: { userId: string | null; data: Record<string, any> | null },
) {
  if (notification.data?.type !== 'field_request_created') return true;
  const [row] = await manager.query(
    `SELECT 1 FROM users u JOIN partner_field_requests r ON r.id::text=$2
    WHERE u.id::text=$1 AND u.role IN ('admin','super_admin') AND u."isActive"=true AND u.status='active' AND r.status='PENDING'`,
    [notification.userId, notification.data.requestId],
  );
  return Boolean(row);
}
