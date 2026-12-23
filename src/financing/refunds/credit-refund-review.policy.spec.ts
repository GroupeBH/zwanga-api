import {
  assertReviewAmounts,
  reviewReason,
} from './credit-refund-review.policy';

describe('Credit refund review policy', () => {
  it('requires a useful, bounded justification', () => {
    expect(reviewReason('  Retour constaté après contrôle  ')).toBe(
      'Retour constaté après contrôle',
    );
    for (const reason of ['', ' '.repeat(20), 'court', 'x'.repeat(1001)])
      expect(() => reviewReason(reason)).toThrow();
  });
  it('allows an explicit zero proposal without a financial movement', () => {
    expect(() => assertReviewAmounts('0', '0', '0', '1000')).not.toThrow();
  });
  it.each(['-10', '01', '10.1', '1e3', '11', '1000000000010'])(
    'rejects non canonical or unrepresentable amount %s',
    (amount) => {
      expect(() =>
        assertReviewAmounts(amount, '0', '1000000000000', '100'),
      ).toThrow();
    },
  );
  it('never refunds more than borrower-origin funds or forgives more than remaining debt', () => {
    expect(() => assertReviewAmounts('100', '200', '100', '200')).not.toThrow();
    expect(() => assertReviewAmounts('110', '200', '100', '200')).toThrow();
    expect(() => assertReviewAmounts('100', '210', '100', '200')).toThrow();
  });
});
