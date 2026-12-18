import { BadRequestException, ConflictException } from '@nestjs/common';
import { OtpChallenge, OtpPurpose } from './otp.types';

export const OTP_PURPOSES: readonly OtpPurpose[] = [
  'phone_verification', 'pin_reset', 'pin_change', 'admin_bootstrap', 'admin_finance',
];

export function assertOtpPurpose(purpose: OtpPurpose): void {
  if (!OTP_PURPOSES.includes(purpose)) throw new BadRequestException('Usage OTP invalide.');
}

// Chosen only by authenticated server use cases, never from a public DTO.
export function isProtectedOtpPurpose(purpose: OtpPurpose): boolean {
  return ['pin_change', 'admin_bootstrap', 'admin_finance'].includes(purpose);
}

export function otpSendBudgetClass(purpose: OtpPurpose): 'public' | 'account' | 'admin' {
  assertOtpPurpose(purpose);
  if (purpose === 'admin_bootstrap' || purpose === 'admin_finance') return 'admin';
  // A self-service session does not prove phone ownership while registration
  // can omit OTP. It must not grant access to the administrative spend reserve.
  return purpose === 'pin_change' ? 'account' : 'public';
}

/** Called under the shared phone lock, before charging or calling a provider. */
export function invalidatedOtpPurposes(
  purpose: OtpPurpose,
  localCode: boolean,
  challenges: ReadonlyArray<{ purpose: OtpPurpose; challenge: OtpChallenge | null }>,
): OtpPurpose[] {
  assertOtpPurpose(purpose);
  // Locally generated codes are bound to their purpose; other providers/usages
  // remain valid. A new finance action replaces only the previous finance code.
  if (localCode) return [purpose];
  const otherKeccel = challenges.filter(entry =>
    entry.purpose !== purpose && entry.challenge?.provider === 'keccel');
  if (!isProtectedOtpPurpose(purpose) && otherKeccel.some(entry => isProtectedOtpPurpose(entry.purpose))) {
    throw new ConflictException({
      code: 'OTP_SECURITY_CHECK_IN_PROGRESS',
      message: 'Une validation de sécurité est déjà en cours. Réessayez après sa validation ou son expiration.',
    });
  }
  // Keccel checks one code per phone. Clear its other purposes before sending,
  // even on timeout, but never invalidate another provider's bound challenge.
  return [purpose, ...otherKeccel.map(entry => entry.purpose)];
}
