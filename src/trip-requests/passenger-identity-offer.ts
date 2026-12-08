import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';

/** Read on the accepting transaction, never from a mobile claim or a cached profile. */
export async function assertOfferPassengerIdentity(
  manager: EntityManager, passengerId: string, tripRequestId: string, offerId: string,
) {
  if (await manager.getRepository(KycDocument).exists({
    where: { userId: passengerId, status: KycStatus.APPROVED },
  })) return;
  throw new BadRequestException({
    code: 'PASSENGER_KYC_REQUIRED', action: 'complete_kyc',
    reason: 'driver_requirement', tripRequestId, offerId,
    message: 'Ce conducteur demande une identité vérifiée. Vous pouvez faire vérifier votre identité ou choisir un autre conducteur sans annuler votre demande.',
  });
}

/** A KYC invitation is informational: no urgent ringing and no personal KYC data. */
export function passengerIdentityOfferNotice(required: boolean) {
  return required ? {
    title: 'Ce conducteur demande une identité vérifiée',
    body: 'Pour voyager avec ce conducteur, vous pouvez faire vérifier votre identité ou choisir un autre conducteur. Votre demande reste ouverte.',
    data: { requiresPassengerKyc: true },
  } : null;
}
