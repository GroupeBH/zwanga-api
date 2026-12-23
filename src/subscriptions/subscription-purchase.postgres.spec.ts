import { randomUUID } from 'node:crypto';
import { BadRequestException, Logger } from '@nestjs/common';
import { DataSource, Table } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { User, UserRole } from '../users/entities/user.entity';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { PaymentsService } from '../payments/payments.service';
import { PaymentSettlementRegistry } from '../payments/payment-settlement.registry';
import { claimSubscriptionPayment } from '../payments/subscription-payment-claim';
import { SubscriptionsService } from './subscriptions.service';
import {
  Subscription,
  SubscriptionPlan,
  SubscriptionStatus,
} from './entities/subscription.entity';
import { DocumentFundingRequest } from './entities/document-funding-request.entity';
import { WalletLedgerEntry } from '../wallet/entities/wallet-ledger-entry.entity';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
// Fresh loopback DB only. Providers, wallet rewards and notifications are simulated.
(bin ? describe : describe.skip)(
  'electronic Pro purchases on isolated PostgreSQL',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    beforeAll(async () => {
      Logger.overrideLogger(false);
      db = await cluster.start();
      db.setOptions({ entities: typeOrmEntities });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION "uuid-ossp"');
      // Use real entity column/enum metadata, but only this domain's tables.
      // No PostGIS, trip schema, application migrations or runtime DB required.
      const runner = db.createQueryRunner();
      try {
        for (const entity of [
          User,
          PaymentTransaction,
          Subscription,
          WalletLedgerEntry,
        ]) {
          await runner.createTable(
            Table.create(db.getMetadata(entity), db.driver),
            true,
            false,
          );
        }
        await runner.query(`ALTER TABLE subscriptions
        ADD FOREIGN KEY ("userId") REFERENCES users(id),
        ADD FOREIGN KEY ("paymentTransactionId") REFERENCES payment_transactions(id)`);
      } finally {
        await runner.release();
      }
    });
    afterAll(() => cluster.stop());
    beforeEach(() => db.query('TRUNCATE users, payment_transactions CASCADE'));

    function deferred() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }
    async function fixture() {
      const user = await db.getRepository(User).save({
        firstName: 'Synthetic',
        lastName: 'Subscription',
        role: UserRole.DRIVER,
        isDriver: true,
      });
      const settings: Record<string, string> = {};
      const config = { get: (key: string) => settings[key] };
      const flex = {
        initiatePayment: jest.fn(async (_input: unknown) => ({
          code: '0',
          message: 'Synthetic accepted',
          orderNumber: randomUUID(),
          paymentUrl: null,
          raw: {},
        })),
        isSuccessfulCode: (code: string) => code === '0',
      };
      const wallet = {
        convertMoneyToPoints: () => 500,
        getPointsCurrency: () => 'PTS',
        payForSubscription: jest.fn(async () => ({
          id: randomUUID(),
          amount: -500,
          currency: 'PTS',
        })),
        awardSubscriptionPaymentTokens: jest.fn(async () => undefined),
      };
      const registry = new PaymentSettlementRegistry();
      const pawa = {
        isConfigured: () => true,
        initiateDeposit: jest.fn(async () => ({
          accepted: true,
          status: 'ACCEPTED',
          raw: {},
          paymentUrl: null,
        })),
      };
      const makeReplica = () => {
        const payments = new PaymentsService(
          db.getRepository(PaymentTransaction),
          config as any,
          flex as any,
          pawa as any,
          registry,
        );
        const subscriptions = new SubscriptionsService(
          db.getRepository(Subscription),
          db.getRepository(DocumentFundingRequest),
          db.getRepository(User),
          config as any,
          { del: async () => undefined } as any,
          payments,
          wallet as any,
          {
            awardSubscriptionReward: async () => undefined,
            reverseSubscriptionReward: async () => undefined,
          } as any,
        );
        subscriptions.onModuleInit();
        return { payments, subscriptions };
      };
      const first = makeReplica();
      const second = makeReplica();
      const dto = {
        plan: SubscriptionPlan.PRO,
        paymentMethod: PaymentMethod.MOBILE_MONEY,
        phone: '+243000000000',
      };
      const buy = (replica = first, patch = {}) =>
        replica.subscriptions.subscribe(user.id, { ...dto, ...patch });
      return {
        user,
        flex,
        pawa,
        settings,
        wallet,
        registry,
        first,
        second,
        buy,
      };
    }
    async function draft(userId: string, extra: Partial<Subscription> = {}) {
      return db.getRepository(Subscription).save({
        userId,
        plan: SubscriptionPlan.PRO,
        status: SubscriptionStatus.PENDING,
        startDate: new Date(),
        endDate: new Date(Date.now() + 30 * 86400000),
        amount: 5000,
        currency: 'CDF',
        ...extra,
      });
    }

    it('commits the pair before HTTP; a second replica reuses it while SQL locks are free', async () => {
      const f = await fixture();
      const entered = deferred(),
        release = deferred();
      const original = f.flex.initiatePayment.getMockImplementation()!;
      f.flex.initiatePayment.mockImplementation(async (input) => {
        entered.resolve();
        await release.promise;
        return original(input);
      });
      const first = f.buy();
      await entered.promise;
      try {
        const second = await f.buy(f.second, {
          paymentMethod: PaymentMethod.CARD,
        });
        expect(second.payment.status).toBe(PaymentStatus.PENDING);
        expect(second.subscription.paymentTransactionId).toBe(
          second.payment.transactionId,
        );
        expect(await db.getRepository(Subscription).count()).toBe(1);
        expect(await db.getRepository(PaymentTransaction).count()).toBe(1);
        // NOWAIT proves that the provider's wait retains neither user nor subscription lock.
        await db.transaction(async (manager) => {
          await manager.query(
            'SELECT id FROM users WHERE id=$1 FOR UPDATE NOWAIT',
            [f.user.id],
          );
          await manager.query(
            'SELECT id FROM subscriptions WHERE id=$1 FOR UPDATE NOWAIT',
            [second.subscription.id],
          );
        });
        await expect(
          f.second.subscriptions.subscribeWithPoints(f.user.id, {
            plan: SubscriptionPlan.PRO,
          }),
        ).rejects.toThrow('déjà en cours');
        expect(f.wallet.payForSubscription).not.toHaveBeenCalled();
      } finally {
        release.resolve();
      }
      await expect(first).resolves.toMatchObject({
        payment: { status: PaymentStatus.INITIATED },
      });
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(1);
    });

    it('serializes a burst across replicas without creating a second financial attempt', async () => {
      const f = await fixture();
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => f.buy(i % 2 ? f.first : f.second)),
      );
      expect(new Set(results.map((r) => r.subscription.id)).size).toBe(1);
      expect(new Set(results.map((r) => r.payment.transactionId)).size).toBe(1);
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(1);
    });

    it('keeps a lost response pending, including after the former 30-minute reuse window', async () => {
      const f = await fixture();
      f.flex.initiatePayment.mockRejectedValue(new Error('synthetic timeout'));
      const original = await f.buy();
      expect(original.payment.status).toBe(PaymentStatus.PENDING);
      await db.query(
        'UPDATE payment_transactions SET "createdAt" = NOW() - INTERVAL \'3 days\'',
      );
      const retried = await f.buy(f.second);
      expect(retried.payment.transactionId).toBe(
        original.payment.transactionId,
      );
      expect(retried.subscription.status).toBe(SubscriptionStatus.PENDING);
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(1);
      await expect(
        f.second.subscriptions.subscribeWithPoints(f.user.id, {
          plan: SubscriptionPlan.PRO,
        }),
      ).rejects.toThrow();
    });

    it('does not overwrite activation when a verified result arrives before initiation returns', async () => {
      const f = await fixture();
      f.flex.initiatePayment.mockImplementation(async () => {
        const payment = await db
          .getRepository(PaymentTransaction)
          .findOneByOrFail({ userId: f.user.id });
        await db.getRepository(PaymentTransaction).update(payment.id, {
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
        });
        // Success recorded, business activation not yet applied: still no token debit.
        await expect(
          f.second.subscriptions.subscribeWithPoints(f.user.id, {
            plan: SubscriptionPlan.PRO,
          }),
        ).rejects.toThrow('vérification');
        expect(f.wallet.payForSubscription).not.toHaveBeenCalled();
        await f.registry.apply({ ...payment, status: PaymentStatus.SUCCEEDED });
        return {
          code: '0',
          message: 'Synthetic accepted',
          orderNumber: randomUUID(),
          paymentUrl: null,
          raw: {},
        };
      });
      const result = await f.buy();
      expect(result.subscription.status).toBe(SubscriptionStatus.ACTIVE);
      const endDate = result.subscription.endDate;
      const replay = await f.buy(f.second);
      expect(replay.subscription.endDate).toEqual(endDate);
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(1);
      expect(await db.getRepository(Subscription).count()).toBe(1);
    });

    it('finalizes a definite rejection before allowing a fresh purchase', async () => {
      const f = await fixture();
      f.flex.initiatePayment.mockRejectedValueOnce(
        new BadRequestException('synthetic rejected'),
      );
      await expect(f.buy()).rejects.toThrow('synthetic rejected');
      expect(
        await db
          .getRepository(Subscription)
          .findOneByOrFail({ userId: f.user.id }),
      ).toMatchObject({ status: SubscriptionStatus.PAYMENT_FAILED });
      await expect(f.buy(f.second)).resolves.toMatchObject({
        payment: { status: PaymentStatus.INITIATED },
      });
      expect(await db.getRepository(PaymentTransaction).count()).toBe(2);
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(2);
    });

    it('keeps the claim open during a rejected FlexPay configuration and provider failover', async () => {
      const f = await fixture();
      f.settings.PAWAPAY_DEPOSITS_ENABLED = 'true';
      f.flex.initiatePayment.mockResolvedValue({
        code: '1',
        message: 'Invalid token',
        orderNumber: null as any,
        paymentUrl: null,
        raw: {},
      });
      // Reconciliation and a second replica see the same open claim while
      // the backup's HTTP request is in flight.
      f.pawa.initiateDeposit.mockImplementationOnce(async () => {
        const [current] = await db.getRepository(PaymentTransaction).find();
        expect(current.provider).toBe(PaymentProvider.PAWAPAY);
        expect(current.status).toBe(PaymentStatus.PENDING);
        await f.registry.apply(current);
        const replay = await f.buy(f.second);
        expect(replay.payment.transactionId).toBe(current.id);
        expect(replay.subscription.status).toBe(SubscriptionStatus.PENDING);
        return { accepted: true, status: 'ACCEPTED', raw: {}, paymentUrl: null };
      });
      const result = await f.buy();
      expect(result.payment.status).toBe(PaymentStatus.INITIATED);
      expect(f.flex.initiatePayment).toHaveBeenCalledTimes(1);
      expect(f.pawa.initiateDeposit).toHaveBeenCalledTimes(1);
      expect(await db.getRepository(Subscription).count()).toBe(1);
      expect(await db.getRepository(PaymentTransaction).count()).toBe(1);
    });

    it('supports a PawaPay-first purchase and reuses the same deposit on replay', async () => {
      const f = await fixture();
      f.settings.PAWAPAY_DEPOSITS_ENABLED = 'true';
      f.settings.PAYMENT_PRIMARY_PROVIDER = 'pawapay';
      const first = await f.buy();
      const second = await f.buy(f.second);
      expect(second.payment.transactionId).toBe(first.payment.transactionId);
      expect(f.pawa.initiateDeposit).toHaveBeenCalledTimes(1);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('rolls back the new subscription if the payment cannot be inserted', async () => {
      const f = await fixture();
      const subscriptions = db.getRepository(Subscription);
      const payments = db.getRepository(PaymentTransaction);
      const candidate = payments.create({
        userId: f.user.id,
        purpose: PaymentPurpose.SUBSCRIPTION_PRO,
        method: PaymentMethod.CARD,
        provider: PaymentProvider.FLEXPAY,
        status: PaymentStatus.PENDING,
        amount: 5000,
        currency: 'CDF',
        reference: 'x'.repeat(121),
      });
      const pending = subscriptions.create({
        userId: f.user.id,
        plan: SubscriptionPlan.PRO,
        status: SubscriptionStatus.PENDING,
        startDate: new Date(),
        endDate: new Date(),
        amount: 5000,
        currency: 'CDF',
      });
      await expect(
        claimSubscriptionPayment(payments, pending, candidate),
      ).rejects.toThrow();
      expect(await subscriptions.count()).toBe(0);
      expect(await payments.count()).toBe(0);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('requires support for a historical pending subscription without payment, in both methods', async () => {
      const f = await fixture();
      const old = await draft(f.user.id);
      await expect(f.buy()).rejects.toThrow('support');
      await expect(
        f.first.subscriptions.subscribeWithPoints(f.user.id, {
          plan: SubscriptionPlan.PRO,
        }),
      ).rejects.toThrow('support');
      expect(
        await db.getRepository(Subscription).findOneByOrFail({ id: old.id }),
      ).toMatchObject({ status: SubscriptionStatus.PENDING });
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
      expect(f.wallet.payForSubscription).not.toHaveBeenCalled();
    });

    it('does not hide pre-existing duplicate pending subscriptions by cancelling them', async () => {
      const f = await fixture();
      await draft(f.user.id);
      await draft(f.user.id);
      await expect(f.buy()).rejects.toThrow('Plusieurs');
      expect(
        await db
          .getRepository(Subscription)
          .countBy({ status: SubscriptionStatus.PENDING }),
      ).toBe(2);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('keeps an orphaned pending electronic payment from allowing a new purchase', async () => {
      const f = await fixture();
      await db.getRepository(PaymentTransaction).save({
        userId: f.user.id,
        purpose: PaymentPurpose.SUBSCRIPTION_PRO,
        method: PaymentMethod.CARD,
        amount: 5000,
        currency: 'CDF',
        reference: 'synthetic-orphan',
      });
      await expect(f.buy()).rejects.toThrow('déjà en cours');
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('reuses an active subscription paid with tokens without calling a provider', async () => {
      const f = await fixture();
      const paid = await f.first.subscriptions.subscribeWithPoints(f.user.id, {
        plan: SubscriptionPlan.PRO,
      });
      const replay = await f.buy(f.second);
      expect(replay.subscription.id).toBe(paid.subscription.id);
      expect(f.wallet.payForSubscription).toHaveBeenCalledTimes(1);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('allows only one winner when electronic and token purchases start together', async () => {
      const f = await fixture();
      const results = await Promise.allSettled([
        f.buy(),
        f.second.subscriptions.subscribeWithPoints(f.user.id, {
          plan: SubscriptionPlan.PRO,
        }),
      ]);
      expect(results.some((result) => result.status === 'fulfilled')).toBe(
        true,
      );
      expect(await db.getRepository(Subscription).count()).toBe(1);
      expect(
        f.flex.initiatePayment.mock.calls.length +
          f.wallet.payForSubscription.mock.calls.length,
      ).toBe(1);
    });

    it('does not resend after a process stops between the committed claim and HTTP', async () => {
      const f = await fixture();
      const subscription = db
        .getRepository(Subscription)
        .create({
          userId: f.user.id,
          plan: SubscriptionPlan.PRO,
          status: SubscriptionStatus.PENDING,
          startDate: new Date(),
          endDate: new Date(),
          amount: 5000,
          currency: 'CDF',
        });
      const payment = db
        .getRepository(PaymentTransaction)
        .create({
          userId: f.user.id,
          purpose: PaymentPurpose.SUBSCRIPTION_PRO,
          method: PaymentMethod.CARD,
          provider: PaymentProvider.FLEXPAY,
          status: PaymentStatus.PENDING,
          amount: 5000,
          currency: 'CDF',
          reference: 'synthetic-process-stopped',
        });
      const claim = await claimSubscriptionPayment(
        db.getRepository(PaymentTransaction),
        subscription,
        payment,
      );
      const replay = await f.buy(f.second);
      expect(replay.payment.transactionId).toBe(claim.payment!.id);
      expect(replay.payment.status).toBe(PaymentStatus.PENDING);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });

    it('makes the generic initiation path unable to bypass the subscription claim', async () => {
      const f = await fixture();
      await expect(
        f.first.payments.initiatePayment({
          userId: f.user.id,
          purpose: PaymentPurpose.SUBSCRIPTION_PRO,
          method: PaymentMethod.CARD,
          amount: 5000,
          currency: 'CDF',
          description: 'synthetic',
        }),
      ).rejects.toThrow('souscription');
      expect(await db.getRepository(PaymentTransaction).count()).toBe(0);
      expect(f.flex.initiatePayment).not.toHaveBeenCalled();
    });
  },
);
