import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { assertPublicDestination } from '../otp/public-otp.policy';
import { guestRideSettings } from '../guest-rides/guest-origin';
import { Transform } from 'class-transformer';
import { Equals, IsString, MaxLength } from 'class-validator';
import type { EntityManager } from 'typeorm';
import { createHash, randomUUID } from 'node:crypto';

export class GuestPassengerDto {
  @IsString() @MaxLength(80)
  name: string;

  @IsString() @MaxLength(32)
  phone: string;

  // The global validation pipe converts non-empty strings (even "false") to true.
  @Transform(({ obj }) => obj.consent === true, { toClassOnly: true })
  @Equals(true)
  consent: true;
}

export interface GuestContact { name: string; phone: string }
export interface GuestRecord extends GuestContact { consentedAt: string; guestId?: string }

// Only gate new contacts. Linked bookings must still complete an existing request.
export function newGuestRecord(config: ConfigService | undefined, input?: GuestPassengerDto, recoveryId?: string) {
  if (input === undefined) return null;
  const settings = guestRideSettings(config);
  if (!config || !settings)
    throw new ServiceUnavailableException({
      code: 'GUEST_RIDES_UNAVAILABLE',
      message: 'Les trajets pour un invité sont temporairement indisponibles.',
    });
  const guest = guestRecord(input, recoveryId)!;
  assertPublicDestination(config, guest.phone.slice(1));
  if (settings.test && createHash('sha256').update(guest.phone).digest('hex') !== settings.test.phoneHash)
    throw new BadRequestException({
      code: 'GUEST_TEST_RECIPIENT_REQUIRED', message: 'Utilisez le numéro invité prévu pour le test.',
    });
  return guest;
}

export function guestRecord(input: GuestPassengerDto | undefined, recoveryId?: string): GuestRecord | null {
  if (input === undefined) return null;
  if (!input || input.consent !== true || recoveryId)
    throw new BadRequestException('Une commande pour un tiers exige son accord et un nouveau départ.');
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/gu, ' ') : '';
  if (!/^[\p{L}][\p{L}\p{M} .’'\-]{1,79}$/u.test(name) || !/\p{L}.*\p{L}/u.test(name))
    throw new BadRequestException('Indiquez le nom de la personne qui voyage.');
  const number = typeof input.phone === 'string' ? input.phone.trim().replace(/[\s().-]/g, '') : '';
  const phone = /^(?:0|243)?[1-9]\d{8}$/.test(number) ? '+243' + number.slice(-9) : number.replace(/^00/, '+');
  if (!/^\+[1-9]\d{7,14}$/.test(phone) || (phone.startsWith('+243') && !/^\+243[1-9]\d{8}$/.test(phone)))
    throw new BadRequestException('Indiquez le numéro de la personne qui voyage, avec son indicatif.');
  return { name, phone, guestId: randomUUID(), consentedAt: new Date().toISOString() };
}

export function assertGuestIdentity(request: { isGuestRide?: boolean }, requiresKyc?: boolean) {
  if (request.isGuestRide && requiresKyc)
    throw new ConflictException('La personne invitée ne dispose pas d’une identité Zwanga vérifiée.');
}

/** Only on an authorized detail read. Re-check assignment and ride state in the contact query. */
export async function requestGuest(manager: EntityManager, id: string, viewer: string): Promise<GuestContact | undefined> {
  const [row] = await manager.query<GuestContact[]>(`
    SELECT r."guestPassenger"->>'name' AS name, r."guestPassenger"->>'phone' AS phone
    FROM trip_requests r WHERE r.id=$1 AND r."isGuestRide" AND r."deletedAt" IS NULL
      AND (r."passengerId"::text=$2 OR (r.status='driver_selected' AND r."selectedDriverId"::text=$2 AND
        (r."tripId" IS NULL OR EXISTS (
          SELECT 1 FROM trips t JOIN bookings b ON b."tripId"=t.id
          WHERE t.id=CASE WHEN r."tripId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN r."tripId"::uuid END AND t."driverId"::text=$2 AND t.status IN ('upcoming','ongoing')
            AND b."passengerId"=r."passengerId" AND b.status='accepted'
            AND NOT b."droppedOff" AND b."droppedOffAt" IS NULL AND NOT b."droppedOffConfirmedByPassenger"
        ))))`, [id, viewer]);
  return row?.name && row.phone ? row : undefined;
}
