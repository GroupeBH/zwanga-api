import { BadRequestException } from '@nestjs/common';
import { canonicalAccountPhone } from '../users/phone-identity';

/** Shared by the pre-validation guard and DTOs: never coerce a credential. */
export function loginPhone(value: unknown): string {
  if (typeof value !== 'string' || value.length > 64) {
    throw new BadRequestException(
      'Le numéro de téléphone doit être une chaîne valide.',
    );
  }
  return canonicalAccountPhone(value);
}
