import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { EntityManager } from 'typeorm';
import { MessagingService } from '../messaging/messaging.service';
import { guestRideSettings, type LocalSmsTest } from './guest-origin';

const invitationMessage = (origin: string, invitation: string, test = false) =>
  (test ? 'Zwanga TEST - ' : 'Zwanga - ') + 'Suivez votre trajet et repondez aux arrets urgents ici : ' + origin + '/invite#' + invitation;

export const onBoard = `b."isGuestRide" AND b.status='accepted' AND b."pickedUp"
  AND NOT b."droppedOff" AND b."droppedOffAt" IS NULL AND NOT b."droppedOffConfirmedByPassenger"
  AND t.status IN ('ongoing','upcoming')`;

// Only confirmed pickups with a new invitation. Linked requests keep the contact on the request.
const pickupContacts = `
  FROM bookings b JOIN trips t ON t.id=b."tripId"
  CROSS JOIN LATERAL (SELECT COALESCE(b."guestPassenger", (
    SELECT r."guestPassenger" FROM trip_requests r
    WHERE r."isGuestRide" AND r."deletedAt" IS NULL AND r.status='driver_selected'
      AND r."tripId"=b."tripId"::text AND r."passengerId"=b."passengerId"
      AND r."selectedDriverId"::text=t."driverId"::text
    ORDER BY r."createdAt" DESC LIMIT 1
  )) AS contact) g
  WHERE ${onBoard} AND b."pickedUpAt" >= now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM guest_ride_access a WHERE a."bookingId"=b.id)
    AND contact->>'guestId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    AND contact->>'phone' ~ '^[+][1-9][0-9]{7,14}$'
  `;

export const collectPickups = `
  INSERT INTO guest_ride_access ("bookingId", "guestId", phone)
  SELECT b.id, (contact->>'guestId')::uuid, contact->>'phone'
  ${pickupContacts}
  ORDER BY b."pickedUpAt" LIMIT 100 ON CONFLICT DO NOTHING`;

type Job = { bookingId: string; invitation: string; phone: string; smsSent: boolean; whatsappSent: boolean; attempts: number };

@Injectable()
export class GuestDelivery {
  private readonly log = new Logger(GuestDelivery.name);
  constructor(private readonly db: EntityManager, private readonly config: ConfigService,
    private readonly messaging: MessagingService) {}

  get settings() { return guestRideSettings(this.config); }
  get enabled() { return Boolean(this.settings); }

  onModuleInit() {
    if (this.config.get('GUEST_RIDES_ENABLED') !== 'local-sms') return;
    if (this.settings?.test) this.log.log('Local guest SMS test active. One invitation only after pickup.');
    else this.log.warn('Local guest SMS test disabled: invalid or expired settings.');
  }

  @Cron('*/10 * * * * *', { waitForCompletion: true })
  async dispatch() {
    const settings = this.settings;
    if (!settings) return;
    const { origin, test } = settings;
    try {
      if (test) {
        await this.dispatchTest(origin, test);
        return;
      }
      await this.db.query(collectPickups);
      // A lease survives worker restarts. Acknowledgements are persisted per channel.
      const jobs: Job[] = await this.db.query(`
        WITH work AS (
          SELECT a."bookingId" FROM guest_ride_access a
          JOIN bookings b ON b.id=a."bookingId" JOIN trips t ON t.id=b."tripId"
          WHERE a."retryAt" <= now() AND a.attempts < 4 AND ${onBoard}
            AND a."issuedAt" > now() - interval '24 hours'
          ORDER BY a."retryAt" LIMIT 12 FOR UPDATE OF a SKIP LOCKED
        ), claimed AS (
          UPDATE guest_ride_access a SET attempts=attempts+1, "retryAt"=now()+interval '60 seconds'
          FROM work WHERE a."bookingId"=work."bookingId" RETURNING a.*
        ) SELECT * FROM claimed`);
      await Promise.all(jobs.map(job => this.deliver(job, origin)));
    } catch { this.log.warn('Guest invitation processing deferred'); }
  }

  // Claim one NEW pickup before contacting the provider. No retry on an uncertain receipt,
  // no WhatsApp and no processing of the regular queue during a local SMS test.
  private async dispatchTest(origin: string, test: LocalSmsTest) {
    const job = await this.db.transaction(async db => {
      const [lock] = await db.query("SELECT pg_try_advisory_xact_lock(hashtext('guest-local-sms')) AS held");
      if (!lock.held) return;
      const [row] = await db.query<Job[]>(`
        INSERT INTO guest_ride_access ("bookingId", "guestId", phone, attempts, "retryAt")
        SELECT b.id, (contact->>'guestId')::uuid, contact->>'phone', 1, NULL
        ${pickupContacts}
          AND b."pickedUpAt" >= $2 AND b."createdAt" >= $2
          AND encode(sha256(convert_to(contact->>'phone','UTF8')), 'hex') = $1
          AND NOT EXISTS (SELECT 1 FROM guest_ride_access a WHERE a."issuedAt" >= $2)
        ORDER BY b."pickedUpAt", b.id LIMIT 1 ON CONFLICT DO NOTHING RETURNING *`,
        [test.phoneHash, test.since]);
      return row;
    });
    if (!job) return;
    const sent = await this.messaging.sendGuestMessage('sms', job.phone,
      invitationMessage(origin, job.invitation, true));
    if (sent) {
      await this.db.query('UPDATE guest_ride_access SET "smsSent"=true WHERE "bookingId"=$1', [job.bookingId]);
      this.log.log('Local guest SMS accepted by provider.');
    } else this.log.warn('Local guest SMS not confirmed. No automatic retry.');
  }

  private async deliver(job: Job, origin: string) {
    const message = invitationMessage(origin, job.invitation);
    const [sms, wa] = await Promise.all([
      job.smsSent || this.messaging.sendGuestMessage('sms', job.phone, message),
      job.whatsappSent || this.messaging.sendGuestMessage('whatsapp', job.phone, message),
    ]);
    await this.db.query(`UPDATE guest_ride_access SET "smsSent"=$2, "whatsappSent"=$3,
      "retryAt"=CASE WHEN ($2 AND $3) OR attempts>=4 THEN NULL ELSE now()+interval '30 seconds'*attempts END
      WHERE "bookingId"=$1 AND attempts=$4`, [job.bookingId, sms, wa, job.attempts]);
    if (job.attempts >= 4 && (!sms || !wa)) this.log.warn('Guest invitation channel unavailable');
  }

  @Cron('13 * * * *')
  async expire() {
    await this.db.query('DELETE FROM guest_ride_sessions WHERE expires<=now()');
    await this.db.query(`UPDATE guest_ride_access SET "retryAt"=NULL, "codeHash"=NULL
      WHERE ("retryAt" IS NOT NULL OR "codeHash" IS NOT NULL) AND "issuedAt"<now()-interval '24 hours'`);
    await this.db.query(`UPDATE guest_ride_access SET phone=NULL
      WHERE phone IS NOT NULL AND "issuedAt"<now()-interval '30 days'`);
    // Keep operational identifiers and consent evidence, remove only contact data.
    // Never strip a contact from a pending or active ride. Bound each replica's work.
    await this.db.query(`WITH due AS (
      SELECT id FROM bookings
      WHERE "isGuestRide" AND "guestPassenger" ?| array['name','phone']
        AND status IN ('completed','cancelled','expired','rejected','no_show')
        AND "updatedAt" < now()-interval '30 days'
      ORDER BY "updatedAt",id LIMIT 500 FOR UPDATE SKIP LOCKED
    ) UPDATE bookings b SET "guestPassenger"=b."guestPassenger"-'name'-'phone'
      FROM due WHERE b.id=due.id`);
    await this.db.query(`WITH due AS (
      SELECT r.id FROM trip_requests r
      WHERE r."isGuestRide" AND r."guestPassenger" ?| array['name','phone']
        AND r."updatedAt" < now()-interval '30 days'
        AND (r.status IN ('cancelled','expired') OR r."deletedAt" IS NOT NULL OR
          (r.status='driver_selected' AND EXISTS (
            SELECT 1 FROM bookings b WHERE b."tripId"::text=r."tripId" AND b."passengerId"=r."passengerId"
              AND b."isGuestRide" AND b.status IN ('completed','cancelled','expired','rejected','no_show'))))
        AND NOT EXISTS (
          SELECT 1 FROM bookings b WHERE b."tripId"::text=r."tripId" AND b."passengerId"=r."passengerId"
            AND (b.status IN ('pending','accepted','boarding_uncertain') OR b."updatedAt" >= now()-interval '30 days'))
      ORDER BY r."updatedAt",r.id LIMIT 500 FOR UPDATE OF r SKIP LOCKED
    ) UPDATE trip_requests r SET "guestPassenger"=r."guestPassenger"-'name'-'phone'
      FROM due WHERE r.id=due.id`);
  }
}
