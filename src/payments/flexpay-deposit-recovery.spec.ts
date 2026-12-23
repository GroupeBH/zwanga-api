import { bindVerifiedDepositOrder } from './flexpay-deposit-recovery';
import { PaymentsService } from './payments.service';
import { Logger } from '@nestjs/common';

function fixture(patch = {}) {
  const payment = {
    id: 'payment',
    provider: 'flexpay',
    purpose: 'wallet_top_up',
    status: 'pending',
    reference: 'merchant',
    amount: 5000,
    currency: 'CDF',
    orderNumber: null,
    ...patch,
  };
  const check = {
    code: '0',
    transaction: {
      reference: 'merchant',
      orderNumber: 'order',
      amount: '5000',
      currency: 'CDF',
    },
    raw: { verified: true },
  };
  const manager = {
    findOne: jest.fn().mockResolvedValue(payment),
    save: jest.fn(async (_entity, value) => value),
  };
  const repository = {
    findOne: jest.fn().mockResolvedValue(payment),
    manager: { transaction: jest.fn((work) => work(manager)) },
  };
  const flex = { checkTransaction: jest.fn().mockResolvedValue(check) };
  const redis = { set: jest.fn().mockResolvedValue('OK') };
  const service = new PaymentsService(
    repository as never,
    {} as never,
    flex as never,
    {} as never,
    {} as never,
    { getClient: () => redis } as never,
  );
  const apply = jest
    .spyOn(service as any, 'applyFlexPayCheckResult')
    .mockImplementation(async (value) => value);
  return { payment, check, manager, repository, flex, service, apply, redis };
}

describe('Unbound FlexPay deposit recovery', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());
  it('checks the provider outside the transaction, binds under lock and uses the normal settlement verification', async () => {
    const f = fixture();
    f.flex.checkTransaction.mockImplementation(async () => {
      expect(f.repository.manager.transaction).not.toHaveBeenCalled();
      return f.check;
    });
    await f.service.recoverFlexPayDepositOrder('payment', 'order');
    expect(f.manager.findOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
    );
    expect(f.manager.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ orderNumber: 'order', status: 'pending' }),
    );
    expect(f.apply).toHaveBeenCalledTimes(1);
  });
  it.each([
    { reference: 'foreign' },
    { reference: 'order' },
    { reference: null },
    { orderNumber: null },
    { orderNumber: 'foreign' },
    { amount: '1' },
    { amount: '5e3' },
    { amount: null },
    { currency: 'USD' },
    { currency: null },
  ])(
    'refuses insufficient/foreign proof %j without persisting or settling',
    async (patch) => {
      const f = fixture();
      Object.assign(f.check.transaction, patch);
      await expect(
        f.service.recoverFlexPayDepositOrder('payment', 'order'),
      ).rejects.toThrow();
      expect(f.manager.save).not.toHaveBeenCalled();
      expect(f.apply).not.toHaveBeenCalled();
    },
  );
  it('refuses a failed outer check even if its transaction claims success', async () => {
    const f = fixture();
    f.check.code = '1';
    await expect(
      f.service.recoverFlexPayDepositOrder('payment', 'order'),
    ).rejects.toThrow();
    expect(f.manager.save).not.toHaveBeenCalled();
  });
  it.each([
    { provider: 'pawapay' },
    { purpose: 'driver_payout' },
    { purpose: 'referral_payout' },
    { purpose: 'admin_payout' },
    { orderNumber: 'different' },
  ])(
    'rejects incompatible payments before any provider call: %j',
    async (patch) => {
      const f = fixture(patch);
      await expect(
        f.service.recoverFlexPayDepositOrder('payment', 'order'),
      ).rejects.toThrow();
      expect(f.flex.checkTransaction).not.toHaveBeenCalled();
    },
  );
  it('rechecks mutable evidence under the database lock', async () => {
    const f = fixture();
    f.manager.findOne.mockResolvedValue({ ...f.payment, amount: 9000 });
    await expect(
      f.service.recoverFlexPayDepositOrder('payment', 'order'),
    ).rejects.toThrow();
    expect(f.manager.save).not.toHaveBeenCalled();
  });
  it('does not overwrite an already-bound payment', async () => {
    const f = fixture({ orderNumber: 'order', status: 'succeeded' });
    await bindVerifiedDepositOrder(
      f.repository as never,
      'payment',
      'order',
      f.check as never,
    );
    expect(f.manager.save).not.toHaveBeenCalled();
  });
  it('treats an unsigned callback only as a hint and ignores its claimed success', async () => {
    const f = fixture();
    jest
      .spyOn(f.service as any, 'findTransactionByReferenceOrOrderNumber')
      .mockResolvedValue(f.payment);
    await (f.service as any).verifyFlexPayCallback({
      reference: 'merchant',
      orderNumber: 'order',
      code: '0',
    });
    expect(f.flex.checkTransaction).toHaveBeenCalledWith('order');
    expect(f.apply).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'pending' }),
      f.check,
    );
  });
  it.each([429, 503])(
    'prevents an outgoing check when the shared callback guard returns %s',
    async (status) => {
      const f = fixture();
      jest
        .spyOn(f.service as any, 'findTransactionByReferenceOrOrderNumber')
        .mockResolvedValue(f.payment);
      if (status === 429) f.redis.set.mockResolvedValueOnce(null);
      else f.redis.set.mockRejectedValueOnce(new Error('offline'));
      await expect(
        (f.service as any).verifyFlexPayCallback({
          reference: 'merchant',
          orderNumber: 'another-order',
          code: '0',
        }),
      ).rejects.toMatchObject({ status });
      expect(f.flex.checkTransaction).not.toHaveBeenCalled();
      expect(f.manager.save).not.toHaveBeenCalled();
      expect(f.redis.set).toHaveBeenCalledWith(
        'payments:flexpay:unbound-check:v1:payment',
        '1',
        { NX: true, EX: 5 },
      );
      await f.service.recoverFlexPayDepositOrder('payment', 'order');
      expect(f.flex.checkTransaction).toHaveBeenCalledTimes(1);
    },
  );
  it('never binds if provider verification times out', async () => {
    const f = fixture();
    f.flex.checkTransaction.mockRejectedValue(new Error('timeout'));
    await expect(
      f.service.recoverFlexPayDepositOrder('payment', 'order'),
    ).rejects.toThrow('timeout');
    expect(f.repository.manager.transaction).not.toHaveBeenCalled();
  });
});
