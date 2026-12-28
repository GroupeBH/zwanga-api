import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { SafetyAdminSms1780000187000 } from '../database/migrations/1780000187000-SafetyAdminSms';
import { rescueSupportPushAllowed } from '../support/rescue-support-notifications';
import { SupportTicket } from '../support/entities/support-ticket.entity';
import { SupportTicketMessage } from '../support/entities/support-ticket-message.entity';
import { SafetyAlert, SafetyAlertType, SafetyAlertStatus } from './entities/safety-alert.entity';
import { alertAdmins, recentSos } from './safety-admin-alert';
import { SafetyAdminSmsService } from './safety-admin-sms.service';

import { AdminWebPush1780000163000 } from '../database/migrations/1780000163000-AdminWebPush';
import { AdminWebPushService } from '../notifications/admin-web-push.service';
import * as webPush from 'web-push';

jest.mock('web-push', () => ({ sendNotification: jest.fn().mockResolvedValue({}) }));

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('SOS admin on disposable PostgreSQL', () => {
  const cluster = new IsolatedPostgres(bin!);
  const owner = randomUUID(), admin = randomUUID(), other = randomUUID();
  const migration = new SafetyAdminSms1780000187000();
  let db: DataSource;
  const sendSafetyAlert = jest.fn();
  const worker = (enabled = true) => new SafetyAdminSmsService(db,
    { get: () => String(enabled) } as any, { assertConfigured() {}, sendSafetyAlert } as any);
  function submit(enabled = true) {
    return db.transaction(async tx => {
      const existing = await recentSos(tx, owner);
      if (existing) return existing.id;
      const alert = await tx.save(SafetyAlert, { id: randomUUID(), userId: owner,
        type: SafetyAlertType.EMERGENCY, status: SafetyAlertStatus.ACTIVE, createdAt: new Date() });
      await alertAdmins(tx, alert, enabled);
      return alert.id;
    });
  }
  beforeAll(async () => {
    db = await cluster.start();
    db.setOptions({entities: [new EntitySchema<SafetyAlert>({
      name: 'SafetyAlert', target: SafetyAlert, tableName: 'safety_alerts',
      columns: { id: { type: 'uuid', primary: true }, userId: { type: 'uuid' },
        type: { type: String }, status: { type: String }, createdAt: { type: 'timestamptz' } },
    }), new EntitySchema<SupportTicket>({
      name: 'SupportTicket', target: SupportTicket, tableName: 'support_tickets',
      columns: { id: { type: 'uuid', primary: true, default: () => 'gen_random_uuid()' }, userId: { type: 'uuid' },
        subject: { type: String }, status: { type: String }, category: { type: String },
        priority: { type: String }, lastMessageAt: { type: Date }, assignedAdminId: { type:'uuid', nullable:true } },
    }), new EntitySchema<SupportTicketMessage>({
      name: 'SupportTicketMessage', target: SupportTicketMessage, tableName: 'support_ticket_messages',
      columns: { id: { type: 'uuid', primary: true, default: () => 'gen_random_uuid()' }, ticketId: { type:'uuid' },
        senderId: { type: 'uuid' }, content: { type: String }, isInternal: { type: Boolean } },
    })]});
    await (db as any).buildMetadatas();
    await db.synchronize();
    await db.query(`CREATE TABLE users (id uuid PRIMARY KEY, role text, status text DEFAULT 'active',
        "deletedAt" timestamp, "isActive" boolean DEFAULT true, "isPhoneVerified" boolean, phone text);
      CREATE TABLE partner_field_requests (id uuid PRIMARY KEY, status text);
      CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "createdAt" timestamptz DEFAULT now(),
        "isActive" boolean DEFAULT true, "isRead" boolean DEFAULT false, "eventKey" text UNIQUE, "userId" uuid, "fcmToken" text, title text,
        body text, data jsonb, status text, "isAutomatic" boolean);`);
    await db.transaction(m => new AdminWebPush1780000163000().up(m.queryRunner!));
    await db.transaction(m => migration.up(m.queryRunner!));
  }, 60000);
  afterAll(async () => { await cluster.stop(); }, 30000);
  beforeEach(async () => {
    sendSafetyAlert.mockReset();
    await db.query('TRUNCATE admin_web_push_deliveries, admin_web_push_subscriptions, users, support_tickets, support_ticket_messages, notifications, safety_alerts, safety_admin_sms');
    await db.query(`INSERT INTO users (id,role,"isPhoneVerified",phone,"isActive") VALUES
      ($1,'passenger',true,'+243800000000',true), ($2,'admin',true,'+243800000001',true),
      ($3,'super_admin',false,'+243800000002',true),(gen_random_uuid(),'admin',true,'+243800000003',false)`,
    [owner,admin,other]);
  });
  it('deduplicates concurrent requests, tickets and SMS, and targets active admins', async () => {
    await db.query(`INSERT INTO admin_web_push_subscriptions ("userId",endpoint,p256dh,auth)
      VALUES ($1,$2,'test','test')`, [admin,'https://fcm.googleapis.com/fcm/send/' + admin]);
    const [a,b] = await Promise.all([submit(),submit()]);
    expect(a).toBe(b);
    expect(await db.query('SELECT category,priority FROM support_tickets')).toEqual([{category:'safety',priority:'urgent'}]);
    expect(await db.query('SELECT content FROM support_ticket_messages')).toHaveLength(1);
    const notices = await db.query('SELECT * FROM notifications');
    expect(notices.map(n => n.userId).sort()).toEqual([admin,other].sort());
    expect(await rescueSupportPushAllowed(db.manager, notices[0])).toBe(true);
    const push = new AdminWebPushService(db, { get: () => 'test', getOrThrow: () => 'test' } as any);
    const sender = jest.mocked(webPush.sendNotification);
    await push.dispatch();
    await push.dispatch();
    expect(sender).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(String(sender.mock.calls[0][1]));
    expect(payload).toEqual({type:'safety_admin_alert',ticketId:notices[0].data.ticketId,notificationId:expect.any(String)});
    await Promise.all([worker().tick(),worker().tick()]);
    expect(sendSafetyAlert.mock.calls).toEqual([['243800000001',a.slice(0,8)]]);
    expect(await db.query('SELECT state FROM safety_admin_sms')).toEqual([{state:'accepted'}]);
  });
  it.each(["UPDATE users SET role='passenger'", "UPDATE safety_alerts SET status='resolved'",
    "UPDATE support_tickets SET status='closed'"])('rechecks delivery after %s', async sql => {
    await submit();
    await db.query(sql);
    const [notice] = await db.query('SELECT * FROM notifications');
    expect(await rescueSupportPushAllowed(db.manager,notice)).toBe(false);
    await worker().tick();
    expect(sendSafetyAlert).not.toHaveBeenCalled();
    expect(await db.query('SELECT state FROM safety_admin_sms')).toEqual([{state:'skipped'}]);
  });
  it('does not resend ambiguous SMS or enqueue when disabled', async () => {
    await submit(false);
    expect(await db.query('SELECT state FROM safety_admin_sms')).toHaveLength(0);
    await db.query("UPDATE safety_alerts SET status='resolved'");
    await submit();
    await worker(false).tick();
    expect(sendSafetyAlert).not.toHaveBeenCalled();
    sendSafetyAlert.mockRejectedValueOnce(new Error('sensitive provider detail'));
    await worker().tick();
    await worker().tick();
    expect(sendSafetyAlert).toHaveBeenCalledTimes(1);
    expect(await db.query('SELECT state FROM safety_admin_sms')).toEqual([{state:'uncertain'}]);
    await db.transaction(m => migration.down(m.queryRunner!));
    await db.transaction(m => migration.up(m.queryRunner!));
  });
  it('keeps the SMS cooldown after resolution and does not replay expired alerts', async () => {
    await submit();
    await db.query("UPDATE safety_alerts SET status='resolved'");
    await submit();
    expect(await db.query('SELECT id FROM support_tickets')).toHaveLength(2);
    expect(await db.query('SELECT state FROM safety_admin_sms')).toHaveLength(1);
    await db.query(`UPDATE safety_admin_sms SET "createdAt"=now()-interval '11 minutes'`);
    await worker().tick();
    expect(await db.query('SELECT state FROM safety_admin_sms')).toEqual([{state:'skipped'}]);
    expect(sendSafetyAlert).not.toHaveBeenCalled();
  });
});
