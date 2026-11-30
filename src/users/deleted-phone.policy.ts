import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { canonicalAccountPhone } from './phone-identity';

export const DELETED_PHONE_MESSAGE =
  'Ce numéro est associé à un compte supprimé par un administrateur ou à une ancienne suppression non identifiée. Il ne peut pas être réutilisé pour créer un compte. Contactez le support.';

export const BLOCKED_PHONE_MESSAGE =
  'Ce numéro est associé à un compte suspendu ou désactivé. Il ne peut pas être utilisé pour créer un nouveau compte. Contactez le support.';

export function blockedRegistrationPhone(): ConflictException {
  return new ConflictException({ code: 'PHONE_REGISTRATION_BLOCKED', message: BLOCKED_PHONE_MESSAGE });
}

/** Early feedback only; the database trigger is the final, concurrent write guard. */
export async function assertPhoneNotDeleted(
  manager: Pick<EntityManager, 'query'>,
  phone: string,
): Promise<void> {
  const rows: { deleted: boolean }[] = await manager.query(
    `SELECT p."deletedAt" IS NOT NULL AS deleted
     FROM public.user_phone_identities p LEFT JOIN public.users u ON u.id = p."userId"
     WHERE p.phone = $1 AND (p."deletedAt" IS NOT NULL OR p."blockedAt" IS NOT NULL
       OR u.status IN ('suspended', 'inactive') OR u."isActive" = false)`,
    [canonicalAccountPhone(phone)],
  );
  if (rows.length) {
    if (!rows[0].deleted) throw blockedRegistrationPhone();
    throw new ConflictException({
      code: 'PHONE_PREVIOUSLY_DELETED',
      message: DELETED_PHONE_MESSAGE,
    });
  }
}
