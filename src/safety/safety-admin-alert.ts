import type { EntityManager } from 'typeorm';
import { In, MoreThan } from 'typeorm';
import { SupportTicketCategory, SupportTicketPriority } from '../support/entities/support-ticket.entity';
import { createSupportTicket } from '../support/create-support-ticket';
import { SafetyAlert, SafetyAlertStatus, SafetyAlertType } from './entities/safety-alert.entity';

export async function recentSos(manager: EntityManager, userId: string) {
  await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['sos:' + userId]);
  return manager.findOne(SafetyAlert, {
    where: {
      userId, status: SafetyAlertStatus.ACTIVE,
      type: In([SafetyAlertType.EMERGENCY, SafetyAlertType.MANUAL_ALERT]),
      createdAt: MoreThan(new Date(Date.now() - 120_000)),
    },
    order: { createdAt: 'DESC' },
  });
}

export async function alertAdmins(manager: EntityManager,
  alert: SafetyAlert, smsEnabled: boolean) {
  const ticket = await createSupportTicket(manager, alert.userId, {
    category: SupportTicketCategory.SAFETY,
    priority: SupportTicketPriority.URGENT,
    subject: 'SOS · Intervention urgente',
    message: 'SOS déclenché dans Zwanga. Contacter immédiatement la personne et vérifier sa situation. ' +
      'Référence de l’alerte · ' + alert.id,
  });
  const recipients = `FROM users u WHERE u.role IN ('admin','super_admin')
    AND u."isActive" AND u.status='active' AND u."deletedAt" IS NULL`;
  await manager.query(`INSERT INTO notifications ("eventKey","userId","fcmToken",title,body,data,status,"isAutomatic")
    SELECT 'safety-admin:'||$1::text||':'||u.id,u.id,'','SOS Zwanga · Urgent',
      'Une personne demande de l’aide. Ouvrez le ticket urgent dans Assistance.',
      jsonb_build_object('type','safety_admin_alert','ticketId',$2::text,'alertId',$1::text),'pending',false
    ${recipients} ON CONFLICT ("eventKey") DO NOTHING`, [alert.id, ticket.id]);

  if (smsEnabled) {
    await manager.query(`INSERT INTO safety_admin_sms ("alertId","adminId","ticketId")
      SELECT $1,u.id,$2 ${recipients} AND u."isPhoneVerified" AND u.phone IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM safety_admin_sms s JOIN safety_alerts a ON a.id=s."alertId"
        WHERE s."adminId"=u.id AND a."userId"=$3 AND s."createdAt">now()-interval '2 minutes')
      ON CONFLICT DO NOTHING`, [alert.id, ticket.id, alert.userId]);
  }
}
