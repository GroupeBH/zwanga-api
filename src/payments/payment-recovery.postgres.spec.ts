import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { ReconcileFlexPayDeposits1780000067000 } from '../database/migrations/1780000067000-ReconcileFlexPayDeposits';
import { FinancialRecovery1780000083000 } from '../database/migrations/1780000083000-FinancialRecovery';
import { PaymentReconciliationReview1780000167000 } from '../database/migrations/1780000167000-PaymentReconciliationReview';
import { ValidatePaymentReviewConstraint1780000169000 } from '../database/migrations/1780000169000-ValidatePaymentReviewConstraint';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';
import { PaymentsService } from './payments.service';
import { PaymentGatewayUnavailableError } from './payment-provider.policy';
import { PaymentSettlementRegistry } from './payment-settlement.registry';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentReviewRepository } from './payment-review.repository';
import { switchPaymentProvider } from './switch-payment-provider';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'Payment recovery on isolated PostgreSQL, provider simulated',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let protection: { restore(): void; count(): number };
    beforeAll(async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      db = await cluster.start();
      protection = require('../../test/load/isolation.cjs').restrictConnections(
        [(db.options as { port: number }).port],
      );
      db.setOptions({ entities: [PaymentTransaction] });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      // Only prerequisite tables needed by the real historical queue migration.
      // No application database, credentials, SMS, payment or provider endpoint.
      await db.query(`CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE referral_withdrawals (id uuid PRIMARY KEY, "userId" uuid, amount numeric,
        currency text, phone text, status text, "requestedAt" timestamptz, "paymentTransactionId" uuid);
      CREATE TABLE referral_rewards (id uuid, "holdUntil" timestamptz, status text);
      CREATE TABLE wallet_ledger_entries ("paymentTransactionId" uuid, type text);
      CREATE TABLE subscriptions (id uuid, "paymentTransactionId" uuid, status text);
      CREATE TABLE simulated_settlements ("paymentId" uuid PRIMARY KEY)`);
      for (const migration of [
        new ReconcileFlexPayDeposits1780000067000(),
        new FinancialRecovery1780000083000(),
        new PaymentReconciliationReview1780000167000(),
      ]) {
        await db.transaction((manager) => migration.up(manager.queryRunner!));
      }
    });
    afterAll(async () => {
      protection?.restore();
      await cluster.stop();
      jest.restoreAllMocks();
    });
    beforeEach(async () => {
      await db.query(
        'TRUNCATE payment_transactions, payment_reconciliation_review_events, simulated_settlements CASCADE',
      );
    });
    const create = (patch: Partial<PaymentTransaction> = {}) =>
      db.getRepository(PaymentTransaction).save({
        reference: randomUUID(),
        provider: PaymentProvider.FLEXPAY,
        method: PaymentMethod.MOBILE_MONEY,
        amount: 5000,
        currency: 'CDF',
        status: PaymentStatus.PENDING,
        purpose: 'generic',
        ...patch,
      });
    it('preserves the top-up quote and never resubmits the same key after a switch', async () => {
      const userId = randomUUID();
      const request = {
        userId, purpose: PaymentPurpose.WALLET_TOP_UP, relatedEntityType: 'wallet_top_up',
        relatedEntityId: userId, idempotencyKey: randomUUID(), method: PaymentMethod.MOBILE_MONEY,
        currency: 'CDF', amount: 5000, tokenQuantity: 500, phone: '243891234567', description: 'Synthetic',
      };
      const flex = { initiatePayment: jest.fn().mockRejectedValue(
        new PaymentGatewayUnavailableError(PaymentProvider.FLEXPAY, 'offline', { retryable: true }),
      ) };
      const pawa = {
        isConfigured: () => true,
        initiateDeposit: jest.fn().mockResolvedValue({ accepted: true, status: 'ACCEPTED', raw: {} }),
        checkDeposit: jest.fn().mockResolvedValue({ status: 'NOT_FOUND', raw: {} }),
      };
      const service = new PaymentsService(db.getRepository(PaymentTransaction),
        { get: key => key === 'PAWAPAY_DEPOSITS_ENABLED' ? 'true' : undefined } as any,
        flex as any, pawa as any, new PaymentSettlementRegistry());
      const first = await service.initiatePayment(request);
      const replay = await service.initiatePayment(request);
      expect(first.provider).toBe(PaymentProvider.PAWAPAY);
      expect(first.orderNumber).toBeTruthy();
      expect(replay.orderNumber).toBe(first.orderNumber);
      expect(replay.id).toBe(first.id);
      expect(Number(replay.tokenQuantity)).toBe(500);
      expect(flex.initiatePayment).toHaveBeenCalledTimes(1);
      expect(pawa.initiateDeposit).toHaveBeenCalledTimes(1);
      expect(pawa.checkDeposit).toHaveBeenCalledTimes(1);
    });

    it('fences concurrent provider switches and retains one settlement job', async () => {
      const payments = db.getRepository(PaymentTransaction);
      const original = await create();
      const switchOnce = () => switchPaymentProvider(
        payments, original, PaymentProvider.PAWAPAY, 'https://example.invalid/callback',
      );
      const results = await Promise.all([switchOnce(), switchOnce(), switchOnce()]);
      expect(results.filter(result => result.switched)).toHaveLength(1);
      const current = await payments.findOneByOrFail({ id: original.id });
      expect(current.provider).toBe(PaymentProvider.PAWAPAY);
      expect(current.orderNumber).toMatch(/^[0-9a-f-]{36}$/);
      expect(results.every(r => r.payment.orderNumber === current.orderNumber)).toBe(true);
      expect(await db.query('SELECT * FROM payment_settlement_jobs WHERE "paymentId" = $1', [original.id]))
        .toHaveLength(1);
    });

    it('enforces new rows before validation, then validates without blocking payment creation', async () => {
      expect(await db.query(`SELECT convalidated FROM pg_constraint WHERE conname='CHK_payment_review_reason'`)).toEqual([{ convalidated: false }]);
      const payment = await create();
      await expect(db.query(`UPDATE payment_settlement_jobs SET "reviewReason"='invalid' WHERE "paymentId"=$1`, [payment.id])).rejects.toThrow('CHK_payment_review_reason');
      const validator = db.createQueryRunner();
      const writer = db.createQueryRunner();
      await validator.connect();
      await writer.connect();
      try {
        await validator.startTransaction();
        await new ValidatePaymentReviewConstraint1780000169000().up(validator);
        const locks = await validator.query(`SELECT mode FROM pg_locks WHERE pid=pg_backend_pid() AND relation='payment_settlement_jobs'::regclass AND granted`);
        expect(locks).toContainEqual({ mode: 'ShareUpdateExclusiveLock' });
        expect(locks).not.toContainEqual({ mode: 'AccessExclusiveLock' });
        await writer.query("SET statement_timeout='2s'");
        // The INSERT trigger also writes the reconciliation queue while the
        // validation transaction still holds its table lock.
        await writer.manager.getRepository(PaymentTransaction).save({
          reference: randomUUID(), provider: PaymentProvider.FLEXPAY,
          method: PaymentMethod.MOBILE_MONEY, amount: 5000, currency: 'CDF',
          status: PaymentStatus.PENDING, purpose: 'generic',
        });
        await validator.commitTransaction();
        expect(await db.query(`SELECT convalidated FROM pg_constraint WHERE conname='CHK_payment_review_reason'`)).toEqual([{ convalidated: true }]);
      } finally {
        if (validator.isTransactionActive) await validator.rollbackTransaction();
        await writer.query('RESET statement_timeout');
        await writer.release();
        await validator.release();
      }
    });
    const due = (id: string, attempts = 0, ageMinutes = 0) =>
      db.query(
        `UPDATE payment_settlement_jobs
    SET "nextAttemptAt" = now(), attempts = $2, "createdAt" = now() - $3::int * interval '1 minute'
    WHERE "paymentId" = $1`,
        [id, attempts, ageMinutes],
      );
    const job = async (id: string) =>
      (
        await db.query(
          `SELECT *, "nextAttemptAt"::text AS due
    FROM payment_settlement_jobs WHERE "paymentId" = $1`,
          [id],
        )
      )[0];
    const worker = (reconcilePayment = jest.fn().mockResolvedValue(false)) => ({
      reconcilePayment,
      worker: new PaymentReconciliationService(db, {
        reconcilePayment,
      } as never),
    });
    function service(payment: PaymentTransaction, order: string) {
      const raw = {
        code: '0',
        transaction: {
          orderNumber: order,
          reference: payment.reference,
          amount: '5000',
          currency: 'CDF',
          status: '0',
        },
      };
      const check = { ...raw, raw, message: null };
      const flex = {
        checkTransaction: jest.fn().mockResolvedValue(check),
        isSuccessfulCode: (code: string) => code === '0',
        isSuccessfulTransaction: (value: { status: string }) =>
          value.status === '0',
      };
      const apply = jest.fn(async (value: PaymentTransaction) =>
        db.query(
          'INSERT INTO simulated_settlements ("paymentId") VALUES ($1) ON CONFLICT DO NOTHING',
          [value.id],
        ),
      );
      // Redis coordination is exercised separately against two real clients.
      const claim = jest.fn().mockResolvedValueOnce('OK').mockResolvedValue(null);
      return {
        claim,
        flex,
        check,
        apply,
        payments: new PaymentsService(
          db.getRepository(PaymentTransaction),
          { get: () => undefined } as never,
          flex as never,
          {} as never,
          { apply } as never,
          { getClient: () => ({ set: claim }) } as never,
        ),
      };
    }

    it.each([PaymentStatus.FAILED, PaymentStatus.CANCELLED])(
      'keeps %s terminal and records concurrent verified late successes once', async status => {
        const orderNumber = randomUUID();
        const payment = await create({ status, orderNumber });
        const fixture = service(payment, orderNumber);
        const callback = { reference: payment.reference, code: '0', orderNumber };
        const results = await Promise.all([1, 2, 3].map(() => fixture.payments.handleFlexPayCallback(callback)));
        expect(results.map(result => result.status)).toEqual([status, status, status]);
        expect(fixture.flex.checkTransaction).toHaveBeenCalledTimes(3);
        const reviews = new PaymentReviewRepository(db);
        const { items } = await reviews.list(1, 20);
        expect(items).toMatchObject([{ paymentId: payment.id, reviewReason: 'FLEXPAY_LATE_SUCCESS', status }]);
        expect(await db.query('SELECT action FROM payment_reconciliation_review_events')).toEqual([{ action: 'required' }]);
        await expect(reviews.resume(payment.id, Number(items[0].revision), randomUUID())).rejects.toThrow('manuelle');
        expect(await db.query('SELECT * FROM simulated_settlements')).toHaveLength(0);
      },
    );

    it('does not infer a final failure from a free-text message', async () => {
      const orderNumber = randomUUID();
      const payment = await create({ orderNumber });
      const fixture = service(payment, orderNumber);
      fixture.flex.checkTransaction.mockResolvedValue({
        ...fixture.check, message: 'Demande non rejetée',
        transaction: { ...fixture.check.transaction, status: '2' },
      });
      const result = await fixture.payments.handleFlexPayCallback({ reference: payment.reference, code: '0', orderNumber });
      expect(result.status).toBe(PaymentStatus.PENDING);
    });

    it('concurrent recovery binds once, preserves verified success and retries the idempotent settlement', async () => {
      const payment = await create();
      const f = service(payment, 'order');
      await Promise.all([
        f.payments.recoverFlexPayDepositOrder(payment.id, 'order'),
        f.payments.recoverFlexPayDepositOrder(payment.id, 'order'),
      ]);
      await Promise.all([
        f.payments.reconcilePayment(payment.id),
        f.payments.reconcilePayment(payment.id),
      ]);
      const saved = await db
        .getRepository(PaymentTransaction)
        .findOneByOrFail({ id: payment.id });
      expect(saved.status).toBe('succeeded');
      expect(saved.orderNumber).toBe('order');
      expect(
        await db.query('SELECT * FROM simulated_settlements'),
      ).toHaveLength(1);
    });
    it('recovers a top-up through the public callback only with provider proof, including duplicate delivery', async () => {
      const userId = randomUUID();
      const payment = await create({
        purpose: 'wallet_top_up',
        userId,
        relatedEntityType: 'wallet_top_up',
        relatedEntityId: userId,
        tokenQuantity: 500,
      });
      const f = service(payment, 'order');
      const callback = {
        reference: payment.reference,
        code: '0',
        orderNumber: 'order',
      };
      await f.payments.handleFlexPayCallback(callback);
      await f.payments.handleFlexPayCallback(callback);
      expect(f.claim).toHaveBeenCalledTimes(1);
      expect(f.flex.checkTransaction).toHaveBeenCalledTimes(2);
      expect(
        await db.query('SELECT * FROM simulated_settlements'),
      ).toHaveLength(1);
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: payment.id })
        ).status,
      ).toBe('succeeded');
    });
    it('rejects a foreign order replay without changing the second payment', async () => {
      const first = await create();
      const second = await create();
      const f = service(first, 'order');
      await f.payments.recoverFlexPayDepositOrder(first.id, 'order');
      await expect(
        f.payments.recoverFlexPayDepositOrder(second.id, 'order'),
      ).rejects.toThrow();
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: second.id })
        ).orderNumber,
      ).toBeNull();
    });
    it('enforces unique provider order even if the provider contradicts its merchant reference', async () => {
      const first = await create({ orderNumber: 'order' });
      const second = await create();
      await expect(
        service(second, 'order').payments.recoverFlexPayDepositOrder(
          second.id,
          'order',
        ),
      ).rejects.toThrow('déjà liée');
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: first.id })
        ).orderNumber,
      ).toBe('order');
    });
    it('holds no payment lock during provider I/O and validates the fresh amount under lock', async () => {
      const payment = await create();
      const f = service(payment, 'order');
      f.flex.checkTransaction.mockImplementation(async () => {
        await db.transaction(async (manager) => {
          await manager.query("SET LOCAL lock_timeout = '300ms'");
          await manager.query(
            'UPDATE payment_transactions SET amount = 9000 WHERE id = $1',
            [payment.id],
          );
        });
        return f.check;
      });
      await expect(
        f.payments.recoverFlexPayDepositOrder(payment.id, 'order'),
      ).rejects.toThrow();
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: payment.id })
        ).orderNumber,
      ).toBeNull();
    });
    it('routes exhausted work to durable review without changing financial status or retrying forever', async () => {
      const payment = await create({ orderNumber: 'order' });
      await due(payment.id, 11);
      const f = worker();
      await f.worker.reconcile();
      await f.worker.reconcile();
      expect(f.reconcilePayment).toHaveBeenCalledTimes(1);
      expect(await job(payment.id)).toMatchObject({
        attempts: 12,
        reviewReason: 'RETRY_LIMIT_REACHED',
        due: 'infinity',
        completedAt: null,
      });
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: payment.id })
        ).status,
      ).toBe('pending');
      expect(
        await db.query(
          "SELECT * FROM payment_reconciliation_review_events WHERE action = 'required'",
        ),
      ).toHaveLength(1);
    });
    it('reviews an exhausted historical/crashed job without another provider call', async () => {
      const payment = await create({ orderNumber: 'order' });
      await due(payment.id, 500);
      const f = worker();
      await f.worker.reconcile();
      expect(f.reconcilePayment).not.toHaveBeenCalled();
      expect((await job(payment.id)).reviewReason).toBe('RETRY_LIMIT_REACHED');
    });
    it.each([0, 16])(
      'gives missing orders an initiation grace period before review (age %i minutes)',
      async (age) => {
        const payment = await create();
        await due(payment.id, 0, age);
        await worker().worker.reconcile();
        expect((await job(payment.id)).reviewReason).toBe(
          age ? 'MISSING_PROVIDER_ORDER' : null,
        );
      },
    );
    it('protects reviewed work from a legacy acknowledgement and resumes only the reviewed revision', async () => {
      const payment = await create({ orderNumber: 'order' });
      await due(payment.id, 11);
      await worker().worker.reconcile();
      await db.query(
        'UPDATE payment_settlement_jobs SET "nextAttemptAt" = now(), "completedAt" = now() WHERE "paymentId" = $1',
        [payment.id],
      );
      expect(await job(payment.id)).toMatchObject({
        due: 'infinity',
        completedAt: null,
      });
      const reviews = new PaymentReviewRepository(db);
      const actor = randomUUID();
      await expect(reviews.resume(payment.id, 10, actor)).rejects.toThrow();
      await reviews.resume(payment.id, 0, actor);
      expect(await job(payment.id)).toMatchObject({
        revision: 1,
        attempts: 0,
        reviewRequiredAt: null,
      });
      await expect(reviews.resume(payment.id, 0, actor)).rejects.toThrow();
      expect(
        await db.query(
          'SELECT * FROM payment_reconciliation_review_events WHERE action = \'resumed\' AND "actorId" = $1',
          [actor],
        ),
      ).toHaveLength(1);
    });
    it('a newly verified order wakes reviewed work through the existing payment trigger', async () => {
      const payment = await create();
      await due(payment.id, 0, 16);
      await worker().worker.reconcile();
      await service(payment, 'order').payments.recoverFlexPayDepositOrder(
        payment.id,
        'order',
      );
      expect(await job(payment.id)).toMatchObject({
        reviewRequiredAt: null,
        reviewReason: null,
        attempts: 0,
      });
      expect((await job(payment.id)).due).not.toBe('infinity');
    });
    it('never acknowledges an older revision after a callback changes the payment', async () => {
      const payment = await create();
      await due(payment.id, 11, 16);
      const f = worker(
        jest.fn(async () => {
          await db.query(
            'UPDATE payment_transactions SET "orderNumber" = $2 WHERE id = $1',
            [payment.id, 'verified-order'],
          );
          return false;
        }),
      );
      await f.worker.reconcile();
      expect(await job(payment.id)).toMatchObject({
        revision: 1,
        reviewRequiredAt: null,
        completedAt: null,
        attempts: 0,
      });
    });
    it('a reclaimed lease cannot be acknowledged by the previous owner', async () => {
      const payment = await create({ orderNumber: 'order' });
      await due(payment.id, 11);
      const newLease = randomUUID();
      const f = worker(
        jest.fn(async () => {
          await db.query(
            'UPDATE payment_settlement_jobs SET "leaseToken" = $2 WHERE "paymentId" = $1',
            [payment.id, newLease],
          );
          return true;
        }),
      );
      await f.worker.reconcile();
      expect(await job(payment.id)).toMatchObject({
        leaseToken: newLease,
        completedAt: null,
        reviewRequiredAt: null,
      });
    });
    it('reserves claims for both providers even with a FlexPay backlog', async () => {
      const payments = await Promise.all(
        Array.from({ length: 7 }, (_, i) =>
          create({
            orderNumber: randomUUID(),
            provider: i < 5 ? PaymentProvider.FLEXPAY : PaymentProvider.PAWAPAY,
          }),
        ),
      );
      for (const payment of payments) await due(payment.id);
      const f = worker();
      await f.worker.reconcile();
      const ids = f.reconcilePayment.mock.calls.map(([id]) => id);
      expect(ids).toHaveLength(5);
      expect(
        payments.filter(
          (payment) =>
            payment.provider === 'pawapay' && ids.includes(payment.id),
        ),
      ).toHaveLength(2);
    });
    it('lists only review projections and honors pagination', async () => {
      const payment = await create();
      await due(payment.id, 0, 16);
      await worker().worker.reconcile();
      const reviews = new PaymentReviewRepository(db);
      const result = await reviews.list(1, 1);
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).not.toHaveProperty('rawCheckResponse');
      expect(result.items[0]).not.toHaveProperty('phone');
      expect((await reviews.list(2, 1)).items).toHaveLength(0);
      expect(protection.count()).toBe(0);
    });
  },
);
