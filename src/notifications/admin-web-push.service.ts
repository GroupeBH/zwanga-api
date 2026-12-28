import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { ECDH, randomUUID } from 'node:crypto';
import { rescueSupportPushAllowed } from '../support/rescue-support-notifications';

export function validatePushEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new BadRequestException('Adresse push invalide.');
  }
  const allowed =
    url.hostname === 'fcm.googleapis.com' ||
    url.hostname === 'updates.push.services.mozilla.com' ||
    /^[a-z0-9-]+\.push\.services\.mozilla\.com$/.test(url.hostname) ||
    /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname) ||
    url.hostname === 'web.push.apple.com';
  if (
    !allowed ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    endpoint.length > 2048
  )
    throw new BadRequestException('Service push non pris en charge.');
}

@Injectable()
export class AdminWebPushService {
  private readonly logger = new Logger(AdminWebPushService.name);
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
  ) {}
  settings() {
    const publicKey = this.config.get<string>('ADMIN_WEB_PUSH_PUBLIC_KEY');
    return {
      enabled: Boolean(
        publicKey &&
        this.config.get('ADMIN_WEB_PUSH_PRIVATE_KEY') &&
        this.config.get('ADMIN_WEB_PUSH_SUBJECT'),
      ),
      publicKey: publicKey ?? null,
    };
  }
  async subscribe(
    userId: string,
    input: { endpoint: string; keys: { p256dh: string; auth: string } },
  ) {
    if (!this.settings().enabled)
      throw new ServiceUnavailableException(
        'Les alertes navigateur ne sont pas encore configurées.',
      );
    validatePushEndpoint(input.endpoint);
    try {
      if (
        !/^[A-Za-z0-9_-]{87}$/.test(input.keys.p256dh) ||
        !/^[A-Za-z0-9_-]{22}$/.test(input.keys.auth)
      )
        throw Error();
      ECDH.convertKey(
        Buffer.from(input.keys.p256dh, 'base64url'),
        'prime256v1',
      );
    } catch {
      throw new BadRequestException('Clés de notification invalides.');
    }
    await this.db.transaction(async (m) => {
      // Serialize per user to keep a finite number of browser subscriptions.
      const [user] = await m.query(
        `SELECT id FROM users WHERE id=$1 AND role IN ('admin','super_admin') AND "isActive" AND status='active' FOR UPDATE`,
        [userId],
      );
      if (!user)
        throw new BadRequestException('Compte administrateur actif requis.');
      const [count] = await m.query(
        `SELECT count(*)::int AS total FROM admin_web_push_subscriptions WHERE "userId"=$1 AND endpoint<>$2`,
        [userId, input.endpoint],
      );
      if (count.total >= 20)
        throw new BadRequestException(
          'Limite de navigateurs atteinte. Désactivez un ancien navigateur.',
        );
      await m.query(
        `INSERT INTO admin_web_push_subscriptions("userId",endpoint,p256dh,auth) VALUES($1,$2,$3,$4)
        ON CONFLICT(endpoint) DO UPDATE SET "userId"=EXCLUDED."userId",p256dh=EXCLUDED.p256dh,auth=EXCLUDED.auth,"updatedAt"=now(),
        "createdAt"=CASE WHEN admin_web_push_subscriptions."userId"=EXCLUDED."userId" THEN admin_web_push_subscriptions."createdAt" ELSE now() END`,
        [userId, input.endpoint, input.keys.p256dh, input.keys.auth],
      );
    });
    return { subscribed: true };
  }
  async unsubscribe(userId: string, endpoint: string) {
    await this.db.query(
      `DELETE FROM admin_web_push_subscriptions WHERE "userId"=$1 AND endpoint=$2`,
      [userId, endpoint],
    );
    return { subscribed: false };
  }

  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async dispatch(): Promise<void> {
    if (!this.settings().enabled) return;
    try {
      // Independent of mobile FCM delivery status; never replay requests predating opt-in.
      await this.db
        .query(`INSERT INTO admin_web_push_deliveries("notificationId","subscriptionId")
        SELECT n.id,s.id FROM notifications n JOIN admin_web_push_subscriptions s ON s."userId"=n."userId"
        JOIN users u ON u.id=s."userId" JOIN partner_field_requests r ON r.id::text=n.data->>'requestId'
        WHERE n.data->>'type'='field_request_created' AND n."isActive" AND NOT n."isRead"
          AND n."createdAt">now()-interval '1 day' AND n."createdAt">=s."createdAt"
          AND u.role IN ('admin','super_admin') AND u."isActive" AND u.status='active' AND r.status='PENDING'
        ON CONFLICT("notificationId","subscriptionId") DO NOTHING`);
      await this.db.query(`INSERT INTO admin_web_push_deliveries("notificationId","subscriptionId")
        SELECT n.id,s.id FROM notifications n JOIN admin_web_push_subscriptions s ON s."userId"=n."userId"
        WHERE n.data->>'type' IN ('rescue_support_alert','safety_admin_alert') AND n."isActive" AND NOT n."isRead"
          AND n."createdAt">now()-interval '30 minutes' AND n."createdAt">=s."createdAt"
        ON CONFLICT("notificationId","subscriptionId") DO NOTHING`);
      const token = randomUUID();
      const rows: { id: string }[] = await this.db.query(
        `WITH due AS (
        SELECT id FROM admin_web_push_deliveries WHERE status='pending' AND "retryAt"<=now()
        ORDER BY "retryAt",id FOR UPDATE SKIP LOCKED LIMIT 5), claimed AS (
        UPDATE admin_web_push_deliveries d SET "leaseToken"=$1,"retryAt"=now()+interval '2 minutes',attempts=d.attempts+1
        FROM due WHERE due.id=d.id RETURNING d.id) SELECT id FROM claimed`,
        [token],
      );
      await Promise.all(rows.map((row) => this.deliver(row.id, token)));
    } catch {
      this.logger.warn(
        'Admin browser push deferred; notifications remain available in the inbox.',
      );
    }
  }

  private async deliver(id: string, token: string) {
    const [row] = await this.db.query(
      `SELECT d.attempts,s.endpoint,s.p256dh,s.auth,s.id AS "subscriptionId",n.id AS "notificationId",n."userId",n.data,n.data->>'requestId' AS "requestId"
      FROM admin_web_push_deliveries d JOIN admin_web_push_subscriptions s ON s.id=d."subscriptionId"
      JOIN notifications n ON n.id=d."notificationId" AND n."userId"=s."userId"
      JOIN users u ON u.id=s."userId" LEFT JOIN partner_field_requests r
        ON n.data->>'type'='field_request_created' AND r.id::text=n.data->>'requestId'
      WHERE d.id=$1 AND d."leaseToken"=$2 AND d.status='pending' AND d.attempts<=6
        AND n."createdAt">now()-interval '1 day' AND n."isActive" AND NOT n."isRead"
        AND u.role IN ('admin','super_admin') AND u."isActive" AND u.status='active'
        AND (r.status='PENDING' OR n.data->>'type' IN ('rescue_support_alert','safety_admin_alert'))`,
      [id, token],
    );
    if (!row || !await rescueSupportPushAllowed(this.db.manager, row)) {
      await this.finish(id, token, 'suppressed');
      return;
    }
    try {
      const rescue = row.data?.type === 'rescue_support_alert' || row.data?.type === 'safety_admin_alert';
      validatePushEndpoint(row.endpoint);
      // Node 24 supports this synchronous ESM package; load only when sending.
      const webPush: typeof import('web-push') = require('web-push');
      await webPush.sendNotification(
        {
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        },
        JSON.stringify(rescue ? {
          type: row.data.type, ticketId: row.data.ticketId, notificationId: row.notificationId,
        } : {
          title: 'Nouvelle demande d’un agent',
          body: 'Une demande attend votre décision dans Zwanga Admin.',
          requestId: row.requestId,
          notificationId: row.notificationId,
        }),
        {
          TTL: rescue ? 60 : 900,
          urgency: rescue ? 'high' : 'normal',
          timeout: 10000,
          vapidDetails: {
            subject: this.config.getOrThrow('ADMIN_WEB_PUSH_SUBJECT'),
            publicKey: this.config.getOrThrow('ADMIN_WEB_PUSH_PUBLIC_KEY'),
            privateKey: this.config.getOrThrow('ADMIN_WEB_PUSH_PRIVATE_KEY'),
          },
        },
      );
      await this.finish(id, token, 'sent');
    } catch (error) {
      const status = Number((error as { statusCode?: number }).statusCode);
      if (status === 404 || status === 410) {
        await this.db.query(
          'DELETE FROM admin_web_push_subscriptions WHERE id=$1 AND endpoint=$2 AND auth=$3',
          [row.subscriptionId, row.endpoint, row.auth],
        );
      } else if (row.attempts >= 6 || error instanceof BadRequestException)
        await this.finish(id, token, 'failed');
      else
        await this.db.query(
          `UPDATE admin_web_push_deliveries SET "leaseToken"=NULL,"retryAt"=now()+($3*interval '1 second') WHERE id=$1 AND "leaseToken"=$2`,
          [id, token, Math.min(3600, 30 * 2 ** row.attempts)],
        );
    }
  }
  private async finish(id: string, token: string, status: string) {
    await this.db.query(
      `UPDATE admin_web_push_deliveries SET status=$3,"leaseToken"=NULL,"sentAt"=CASE WHEN $3='sent' THEN now() ELSE NULL END WHERE id=$1 AND "leaseToken"=$2`,
      [id, token, status],
    );
  }
}
