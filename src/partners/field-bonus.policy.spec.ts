import {
  assertFieldBonusAmount,
  fieldBonusPeriod,
  FIELD_BONUS_MAX_CDF,
  FIELD_BONUS_MAX_TOKENS,
} from './field-bonus.policy';
import { TOKEN_VALUE_CDF } from '../wallet/token-value.policy';
import { FieldPerformanceService } from './field-performance.service';
import { ReferralsService } from '../referrals/referrals.service';

describe('field bonus monetary ceiling', () => {
  it('opens exactly one month at local midnight, also across New Year', () => {
    const before = new Date('2026-12-31T22:59:59.999Z');
    const midnight = new Date('2026-12-31T23:00:00.000Z');
    expect(fieldBonusPeriod('2026-11', before).period).toBe('2026-11');
    expect(() => fieldBonusPeriod('2026-12', before)).toThrow();
    expect(fieldBonusPeriod('2026-12', midnight).period).toBe('2026-12');
    expect(() => fieldBonusPeriod('2026-11', midnight)).toThrow();
    expect(() => fieldBonusPeriod('2027-01', midnight)).toThrow();
  });
  it('caps the award at 50 000 CDF using the platform token denomination', () => {
    expect(FIELD_BONUS_MAX_CDF).toBe(50_000);
    expect(FIELD_BONUS_MAX_TOKENS * TOKEN_VALUE_CDF).toBe(50_000);
    expect(() => assertFieldBonusAmount(FIELD_BONUS_MAX_TOKENS)).not.toThrow();
  });
  it.each([0, -1, NaN, Infinity, 0.001, FIELD_BONUS_MAX_TOKENS + 0.01, 50_000])(
    'rejects %s before financial work',
    async (amountTokens) => {
      expect(() => assertFieldBonusAmount(amountTokens)).toThrow();
      const transaction = jest.fn();
      const service = new FieldPerformanceService(
        { transaction } as any,
        {} as any,
        {} as any,
      );
      await expect(
        service.award('admin', { amountTokens } as any),
      ).rejects.toThrow();
      expect(transaction).not.toHaveBeenCalled();
      const ledger = Object.create(
        ReferralsService.prototype,
      ) as ReferralsService;
      const query = jest.fn();
      await expect(
        ledger.creditFieldPerformanceBonus(
          { query, queryRunner: { isTransactionActive: true } } as any,
          'user',
          'bonus',
          amountTokens,
          'test',
        ),
      ).rejects.toThrow();
      expect(query).not.toHaveBeenCalled();
    },
  );
});
