import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { EntityManager } from 'typeorm';
import { Throttle } from '@nestjs/throttler';
import { MessagingService } from '../messaging/messaging.service';
import { GuestDelivery, onBoard } from './guest-delivery';

const derive = promisify(scrypt);
export const sessionHash = (value: string) => createHash('sha256').update(value).digest('hex');
// Share no authorization state here. Only recent database-verified sessions
// get their own quota instead of competing for the web relay's IP allowance.
const recentSessions = new Map<string, number>();
function noteSession(digest: string) {
  recentSessions.delete(digest);
  if (recentSessions.size >= 4096) recentSessions.delete(recentSessions.keys().next().value!);
  recentSessions.set(digest, Date.now() + 90_000);
}
export function guestSessionTracker(req: Record<string, any>): string {
  const token = req.body?.session;
  if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) {
    const digest = sessionHash(token);
    if ((recentSessions.get(digest) ?? 0) > Date.now()) return 'guest:' + digest;
  }
  return 'ip:' + (req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || 'unknown');
}
export const GuestSessionThrottle = (limit: number) =>
  Throttle({ default: { limit, ttl: 60_000, getTracker: guestSessionTracker } });

const denied = () => new ForbiddenException('Lien ou code invalide, expiré ou déjà utilisé.');

@Injectable()
export class GuestAccess {
  constructor(private readonly db: EntityManager, private readonly delivery: GuestDelivery,
    private readonly messaging: MessagingService) {}

  async sendCode(invitation: string) {
    const settings = this.delivery.settings;
    if (!settings) throw denied();
    const code = String(randomInt(100000, 1000000));
    // Reserve the cooldown globally, including a failed submission. A link preview never sends an OTP.
    const [row] = await this.db.query(`WITH changed AS (
      UPDATE guest_ride_access a SET "codeHash"=NULL, "codeSentAt"=now(), "codeAttempts"=0,
        "codeCount"="codeCount"+1
      FROM bookings b JOIN trips t ON t.id=b."tripId"
      WHERE a.invitation=$1 AND a."bookingId"=b.id AND ${onBoard}
        AND a."issuedAt">now()-interval '24 hours' AND a."codeCount"<8
        AND ($2::text IS NULL OR (a."issuedAt">=$3 AND encode(sha256(convert_to(a.phone,'UTF8')), 'hex')=$2))
        AND (a."codeSentAt" IS NULL OR a."codeSentAt"<now()-interval '1 minute')
      RETURNING a.phone, a."codeCount"
    ) SELECT * FROM changed`, [invitation, settings.test?.phoneHash ?? null, settings.test?.since ?? null]);
    if (!row) throw new ForbiddenException('Lien indisponible ou envoi récent. Patientez une minute.');
    const hash = (await derive(code, invitation, 32) as Buffer).toString('hex');
    await this.db.query('UPDATE guest_ride_access SET "codeHash"=$2 WHERE invitation=$1 AND "codeCount"=$3',
      [invitation, hash, row.codeCount]);
    const sent = await this.messaging.sendGuestMessage('sms', row.phone,
      'Zwanga - Code de votre trajet invite : ' + code + '. Valable 5 min. Ne le partagez pas.');
    if (!sent) throw new ServiceUnavailableException('SMS non confirmé. Réessayez dans une minute.');
    return { sent: true };
  }

  async verify(invitation: string, code: string) {
    if (!this.delivery.enabled) throw denied();
    // Commit failed attempts too. Only one concurrent verification can consume a challenge.
    const [row] = await this.db.query(`WITH checked AS (
      UPDATE guest_ride_access a SET "codeAttempts"="codeAttempts"+1
      FROM bookings b JOIN trips t ON t.id=b."tripId"
      WHERE a.invitation=$1 AND a."bookingId"=b.id AND ${onBoard}
        AND a."codeHash" IS NOT NULL AND a."codeAttempts"<5
        AND a."issuedAt">now()-interval '24 hours' AND a."codeSentAt">now()-interval '5 minutes'
      RETURNING a."codeHash", a."codeCount"
    ) SELECT * FROM checked`, [invitation]);
    if (!row || !timingSafeEqual(await derive(code, invitation, 32) as Buffer, Buffer.from(row.codeHash, 'hex')))
      throw denied();
    const session = randomBytes(32).toString('hex');
    const [issued] = await this.db.query(`WITH consumed AS (
      UPDATE guest_ride_access SET "codeHash"=NULL WHERE invitation=$1 AND "codeHash"=$2 AND "codeCount"=$3
        AND "codeSentAt">now()-interval '5 minutes' RETURNING "bookingId","issuedAt"
    ), issued AS (
      INSERT INTO guest_ride_sessions(digest,"bookingId",expires)
      SELECT $4,"bookingId","issuedAt"+interval '24 hours' FROM consumed RETURNING 1
    ) SELECT * FROM issued`, [invitation, row.codeHash, row.codeCount, sessionHash(session)]);
    if (!issued) throw denied();
    noteSession(sessionHash(session));
    return { session };
  }

  async fromSession(session: string): Promise<string> {
    if (!this.delivery.enabled) throw denied();
    const digest = sessionHash(session);
    const [row] = await this.db.query('SELECT "bookingId" FROM guest_ride_sessions WHERE digest=$1 AND expires>now()',
      [digest]);
    if (!row) {
      recentSessions.delete(digest);
      throw denied();
    }
    noteSession(digest);
    return row.bookingId;
  }
}
