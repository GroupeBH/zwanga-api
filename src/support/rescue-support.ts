import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { EntityManager } from 'typeorm';
import { enqueueTransactionalNotification } from '../notifications/transactional-notification';
import { SupportTicketCategory, SupportTicketPriority } from './entities/support-ticket.entity';
import { SupportService } from './support.service';

import { searching } from './rescue-support-notifications';

@Injectable()
export class RescueSupport {
  private readonly logger = new Logger(RescueSupport.name);
  constructor(private readonly db: EntityManager, private readonly support: SupportService) {}

  @Cron('*/15 * * * * *', { waitForCompletion: true })
  async dispatch() {
    // Each ticket commits independently. Skip a failed row until the next pass.
    const skipped: string[] = [];
    for (let i = 0; i < 25; i++) {
      let claimed: string | undefined;
      try {
        const processed = await this.db.transaction(async manager => {
          const [job] = await manager.query(`
            SELECT o."bookingId", o.replacement, r."passengerId", r."isGuestRide",
              (${searching} AND b."passengerId"=r."passengerId" AND u."isActive"
                AND u."deletedAt" IS NULL) AS eligible
            FROM ride_rescue_offers o
            JOIN trip_requests r ON r.id=o.replacement
            JOIN bookings b ON b.id=o."bookingId"
            JOIN users u ON u.id=r."passengerId"
            WHERE o."supportDueAt"<=now() AND o."supportTicketId" IS NULL
              AND NOT (o."bookingId"=ANY($1::uuid[]))
            ORDER BY o."supportDueAt" LIMIT 1 FOR UPDATE OF o,r SKIP LOCKED`, [skipped]);
          if (!job) return false;
          claimed = job.bookingId;
          const ticketId = job.eligible ? await this.open(manager, job) : null;
          await manager.query(`UPDATE ride_rescue_offers SET "supportDueAt"=NULL,
            "supportTicketId"=$2 WHERE "bookingId"=$1`, [job.bookingId, ticketId]);
          return true;
        });
        if (!processed) break;
      } catch {
        this.logger.warn('Relance de l’assistance pour un véhicule de secours différée.');
        if (!claimed) break;
        skipped.push(claimed);
      }
    }
  }

  private async open(manager: EntityManager, job: {
    passengerId: string; replacement: string; isGuestRide: boolean;
  }) {
    const { passengerId, replacement: requestId, isGuestRide } = job;
    const ticket = await this.support.createTicketInTransaction(manager, passengerId, {
      category: SupportTicketCategory.SAFETY, priority: SupportTicketPriority.URGENT,
      subject: isGuestRide ? 'Véhicule de secours pour un invité' : 'Véhicule de secours',
      message: 'Dossier ouvert automatiquement par Zwanga après un arrêt d’urgence. ' +
        'Aucun conducteur confirmé après trois minutes de recherche. ' +
        (isGuestRide ? 'Le demandeur suit son invité à distance. ' : '') +
        'Vérifier la recherche avant de contacter le demandeur. Référence de la demande · ' + requestId,
    });
    await manager.query(`INSERT INTO notifications ("eventKey","userId","fcmToken",title,body,data,status,"isAutomatic")
      SELECT 'rescue-support:'||$1::text||':'||u.id,u.id,'','Véhicule de secours · Urgent',
        'Aucun conducteur confirmé après trois minutes. Ouvrez le dossier d’assistance.',
        jsonb_build_object('type','rescue_support_alert','ticketId',$2::text,'requestId',$1::text),'pending',false
      FROM users u WHERE u.role IN ('admin','super_admin') AND u."isActive" AND u.status='active'
        AND u."deletedAt" IS NULL ON CONFLICT ("eventKey") DO NOTHING`, [requestId, ticket.id]);
    await enqueueTransactionalNotification(manager, {
      eventKey: 'rescue-assistance:' + requestId, userId: passengerId,
      title: 'Assistance Zwanga alertée',
      body: 'Votre dossier de secours est ouvert. Suivez-le dans Assistance.',
      data: { type: 'ride_rescue_support_opened', ticketId: ticket.id },
    });
    return ticket.id;
  }
}
