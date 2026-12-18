import { invalidatedOtpPurposes, isProtectedOtpPurpose, OTP_PURPOSES } from './otp-purpose.policy';

describe('OTP purpose isolation', () => {
  it.each(OTP_PURPOSES)('only invalidates its own locally bound %s code', purpose => {
    const challenges = OTP_PURPOSES.map(other => ({
      purpose: other, challenge: { provider: 'mobishastra' as const } as any,
    }));
    expect(invalidatedOtpPurposes(purpose, true, challenges)).toEqual([purpose]);
  });
  it.each(['phone_verification', 'pin_reset'] as const)('%s cannot replace a protected Keccel code', purpose => {
    for (const protectedPurpose of ['pin_change', 'admin_bootstrap'] as const) {
      expect(() => invalidatedOtpPurposes(purpose, false, [{
        purpose: protectedPurpose, challenge: { provider: 'keccel' },
      }])).toThrow('validation de sécurité');
    }
  });
  it('still removes ambiguous Keccel purposes without touching local codes', () => {
    expect(invalidatedOtpPurposes('pin_change', false, [
      { purpose: 'pin_reset', challenge: { provider: 'keccel' } },
      { purpose: 'phone_verification', challenge: { provider: 'keccel' } },
      { purpose: 'admin_finance', challenge: { provider: 'mobishastra' } as any },
    ])).toEqual(['pin_change', 'pin_reset', 'phone_verification']);
  });
  it('the public and protected purpose sets are explicit', () => {
    expect(OTP_PURPOSES.filter(isProtectedOtpPurpose)).toEqual(['pin_change', 'admin_bootstrap', 'admin_finance']);
  });
});
