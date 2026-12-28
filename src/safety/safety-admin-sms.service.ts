import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { MobishastraSmsService } from '../otp/mobishastra-sms.service';
import { normalizeOtpPhone } from '../otp/otp-phone.util';

type Claim = { alertId: string; adminId: string; phone: string | null };

@Injectable()
export class SafetyAdminSmsService {
  private readonly logger = new Logger(SafetyAdminSmsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly sms: MobishastraSmsService,
  ) {}

  async tick(): Promise<void> {
    if (this.config.get('SAFETY_ADMIN_SMS_ENABLED') !== 'true') return;
    // A worker may have exited after the provider accepted a request.
    await this.db.query(`UPDATE safety_admin_sms SET state='uncertain', "updatedAt"=now()
      WHERE state='sending' AND "updatedAt"<now()-interval '2 minutes'`);
    await this.db.query(`UPDATE safety_admin_sms SET state='skipped', "updatedAt"=now()
      WHERE state='pending' AND "createdAt"<=now()-interval '10 minutes'`);
    this.sms.assertConfigured();
    const claims: Claim[] = await this.db.query(`WITH due AS (
      SELECT "alertId","adminId" FROM safety_admin_sms
      WHERE state='pending' AND "createdAt">now()-interval '10 minutes'
      ORDER BY "createdAt","alertId","adminId" FOR UPDATE SKIP LOCKED LIMIT 5
    ), claimed AS (
      UPDATE safety_admin_sms s SET state='sending', "updatedAt"=now() FROM due d
      WHERE d."alertId"=s."alertId" AND d."adminId"=s."adminId"
      RETURNING s.*
    )
    SELECT c."alertId",c."adminId",CASE WHEN
      a.status='active' AND a.type IN ('emergency','manual_alert')
      AND t."userId"=a."userId" AND t.status='open' AND t."assignedAdminId" IS NULL
      AND u."isActive" AND u."deletedAt" IS NULL AND u.status='active'
      AND u.role IN ('admin','super_admin') AND u."isPhoneVerified"
      THEN u.phone END AS phone
    FROM claimed c JOIN users u ON u.id=c."adminId"
      JOIN safety_alerts a ON a.id=c."alertId" JOIN support_tickets t ON t.id=c."ticketId"`);
    await Promise.all(claims.map(row => this.deliver(row)));
  }

  private async deliver(row: Claim) {
    let phone: string | undefined;
    try {
      if (row.phone) phone = normalizeOtpPhone(row.phone);
    } catch {
      // A legacy number must not interrupt delivery to the other admins.
      this.logger.warn('SAFETY_ADMIN_SMS_INVALID_RECIPIENT');
    }
    let state = 'skipped';
    if (phone && /^243\d{9}$/.test(phone)) {
      try {
        await this.sms.sendSafetyAlert(phone, row.alertId.slice(0, 8));
        state = 'accepted';
      } catch {
        state = 'uncertain';
        this.logger.warn('SAFETY_ADMIN_SMS_UNCONFIRMED');
      }
    }
    await this.db.query(`UPDATE safety_admin_sms SET state=$3, "updatedAt"=now()
      WHERE "alertId"=$1 AND "adminId"=$2 AND state='sending'`, [row.alertId, row.adminId, state]);
  }
}
