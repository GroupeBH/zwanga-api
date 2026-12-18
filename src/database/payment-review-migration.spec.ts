import { PaymentReconciliationReview1780000167000 } from './migrations/1780000167000-PaymentReconciliationReview';
import { ValidatePaymentReviewConstraint1780000169000 } from './migrations/1780000169000-ValidatePaymentReviewConstraint';
import { DriverInterruptionLocationEvidence1780000166000 } from './migrations/1780000166000-DriverInterruptionLocationEvidence';
import { DestinationExitQuotes1780000170000 } from './migrations/1780000170000-DestinationExitQuotes';

describe('bounded financial audit migrations', () => {
  it.each(['up', 'down'] as const)('keeps destination quote %s timeouts transaction-scoped', async action => {
    const runner = { isTransactionActive: false, query: jest.fn() } as any;
    const migration = new DestinationExitQuotes1780000170000();
    await expect(migration[action](runner)).rejects.toThrow('transaction');
    expect(runner.query).not.toHaveBeenCalled();
    runner.isTransactionActive = true;
    await migration[action](runner);
    expect(runner.query.mock.calls.slice(0, 2)).toEqual([
      ["SET LOCAL lock_timeout = '3s'"], ["SET LOCAL statement_timeout = '10s'"],
    ]);
  });
  it('adds the check without scanning historical rows under its exclusive lock', async () => {
    const runner = { isTransactionActive: true, query: jest.fn() } as any;
    await new PaymentReconciliationReview1780000167000().up(runner);
    const sql = runner.query.mock.calls.map(([query]: [string]) => query).join('\n');
    expect(sql).toContain('NOT VALID');
    expect(sql).not.toContain('VALIDATE CONSTRAINT');
    expect(sql).toContain("lock_timeout = '5s'");
  });
  it('validates separately with bounded lock and statement timeouts', async () => {
    const runner = { isTransactionActive: true, query: jest.fn() } as any;
    await new ValidatePaymentReviewConstraint1780000169000().up(runner);
    expect(runner.query.mock.calls).toEqual([
      ["SET LOCAL lock_timeout = '5s'"],
      ["SET LOCAL statement_timeout = '30s'"],
      ['ALTER TABLE payment_settlement_jobs VALIDATE CONSTRAINT "CHK_payment_review_reason"'],
    ]);
  });
  it.each([
    new DriverInterruptionLocationEvidence1780000166000(),
    new PaymentReconciliationReview1780000167000(),
    new ValidatePaymentReviewConstraint1780000169000(),
  ])('requires a transaction and forbids erasing financial evidence', async (migration) => {
    const runner = { isTransactionActive: false, query: jest.fn() } as any;
    await expect(migration.up(runner)).rejects.toThrow('transaction');
    expect(runner.query).not.toHaveBeenCalled();
    await expect(migration.down()).rejects.toThrow();
  });
});
