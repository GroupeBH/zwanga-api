import { In } from 'typeorm';
import { claimSubscriptionPayment } from './subscription-payment-claim';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';
import {
  Subscription,
  SubscriptionStatus,
} from '../subscriptions/entities/subscription.entity';
import { User, UserRole } from '../users/entities/user.entity';

describe('subscription payment claim', () => {
  function fixture() {
    const draft = Object.assign(new Subscription(), {
      userId: 'driver',
      status: SubscriptionStatus.PENDING,
      amount: 5000,
      currency: 'CDF',
    });
    const candidate = Object.assign(new PaymentTransaction(), {
      userId: 'driver',
      purpose: PaymentPurpose.SUBSCRIPTION_PRO,
      amount: 5000,
      currency: 'CDF',
      reference: 'synthetic',
    });
    const manager = {
      findOne: jest.fn(async (entity: unknown): Promise<any> =>
        entity === User ? { id: 'driver', role: UserRole.DRIVER } : null,
      ),
      find: jest.fn<Promise<Subscription[]>, any[]>().mockResolvedValue([]),
      findOneBy: jest
        .fn<Promise<PaymentTransaction | null>, any[]>()
        .mockResolvedValue(null),
      save: jest.fn(async (entity: unknown, value: any) => ({
        ...value,
        id: value.id ?? (entity === Subscription ? 'subscription' : 'payment'),
      })),
    };
    const repository = {
      manager: { transaction: jest.fn(async (work: any) => work(manager)) },
    };
    const claim = () =>
      claimSubscriptionPayment(repository as any, draft, candidate);
    return { draft, candidate, manager, repository, claim };
  }

  it('locks the user before creating and linking both records', async () => {
    const f = fixture();
    expect(await f.claim()).toMatchObject({
      created: true,
      subscription: {
        id: 'subscription',
        paymentTransactionId: 'payment',
        paymentReference: 'synthetic',
      },
      payment: {
        id: 'payment',
        relatedEntityType: 'subscription',
        relatedEntityId: 'subscription',
      },
    });
    expect(f.manager.findOne.mock.calls[0]).toEqual([
      User,
      {
        where: { id: 'driver' },
        lock: { mode: 'pessimistic_write' },
      },
    ]);
    expect(f.manager.save.mock.calls.map(([entity]) => entity)).toEqual([
      Subscription,
      PaymentTransaction,
      Subscription,
    ]);
    expect(f.repository.manager.transaction).toHaveBeenCalledTimes(1);
  });

  it.each([
    { userId: 'other-user' },
    { purpose: PaymentPurpose.WALLET_TOP_UP },
    { amount: 1 },
    { currency: 'USD' },
  ])(
    'rejects an incompatible payment %j before entering a transaction',
    async (patch) => {
      const f = fixture();
      Object.assign(f.candidate, patch);
      await expect(f.claim()).rejects.toThrow('incompatible');
      expect(f.repository.manager.transaction).not.toHaveBeenCalled();
    },
  );

  it.each([null, { id: 'driver', role: UserRole.PASSENGER }])(
    'rechecks driver eligibility under the lock: %j',
    async (user) => {
      const f = fixture();
      f.manager.findOne.mockResolvedValueOnce(user);
      await expect(f.claim()).rejects.toThrow();
      expect(f.manager.save).not.toHaveBeenCalled();
    },
  );

  it.each(Object.values(PaymentStatus))(
    'reuses a linked %s attempt without guessing initiation has finished',
    async (status) => {
      const f = fixture();
      const subscription = Object.assign(new Subscription(), {
        ...f.draft,
        id: 'existing',
        paymentTransactionId: 'linked',
      });
      const payment = Object.assign(new PaymentTransaction(), {
        id: 'linked',
        status,
        createdAt: new Date('2020-01-01'),
      });
      f.manager.find.mockResolvedValue([subscription]);
      f.manager.findOneBy.mockResolvedValue(payment);
      expect(await f.claim()).toEqual({
        created: false,
        subscription,
        payment,
      });
      expect(f.manager.find).toHaveBeenCalledWith(
        Subscription,
        expect.objectContaining({ take: 2 }),
      );
      expect(f.manager.findOneBy).toHaveBeenCalledWith(PaymentTransaction, {
        id: 'linked',
        userId: 'driver',
        purpose: PaymentPurpose.SUBSCRIPTION_PRO,
      });
      expect(f.manager.save).not.toHaveBeenCalled();
    },
  );

  it('blocks an unlinked historical purchase instead of deleting it', async () => {
    const f = fixture();
    f.manager.find.mockResolvedValue([f.draft]);
    await expect(f.claim()).rejects.toThrow('support');
    expect(f.manager.save).not.toHaveBeenCalled();
  });

  it('blocks an unresolved payment even if the old subscription has disappeared', async () => {
    const f = fixture();
    f.manager.findOne.mockImplementation(async (entity: unknown) =>
      entity === User
        ? { id: 'driver', role: UserRole.DRIVER }
        : entity === PaymentTransaction
          ? f.candidate
          : null,
    );
    await expect(f.claim()).rejects.toThrow('déjà en cours');
    expect(f.manager.findOne).toHaveBeenCalledWith(PaymentTransaction, {
      where: {
        userId: 'driver',
        purpose: PaymentPurpose.SUBSCRIPTION_PRO,
        status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
      },
    });
    expect(f.manager.save).not.toHaveBeenCalled();
  });
});
