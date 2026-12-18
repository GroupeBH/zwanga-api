import { BadGatewayException } from '@nestjs/common';
import { PaymentsService } from './payments.service';
import { PawaPayService } from './pawapay.service';
import { PaymentSettlementRegistry } from './payment-settlement.registry';
import { PaymentGatewayUnavailableError } from './payment-provider.policy';
import { flexPaySubmissionError, FlexPayPayoutPreparationError } from './flexpay-availability';
import { amountOutOfRangeMessage, PaymentRequestRejectedError } from './payment-request-rejection';
import { hasVerifiedWalletTopUpProof } from './wallet-topup-proof';
import { commitPawaPayState } from './pawapay-payment-state';
import {
  PaymentMethod,
  PaymentProvider,
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';

describe('PawaPay settlement guards', () => {
  let row: PaymentTransaction;
  let repo: any;
  let service: PaymentsService;
  let pawa: any;
  let flex: any;
  let settle: jest.Mock;
  const config: any = {
    get: (key: string) =>
      key === 'PAWAPAY_VERIFY_CALLBACKS' ? 'false' :
      ['PAWAPAY_DEPOSITS_ENABLED', 'PAWAPAY_PAYOUTS_ENABLED'].includes(key) ? 'true' : undefined,
  };
  const parser = new PawaPayService({} as any, config);
  const callback = (patch = {}) => ({
    depositId: id,
    status: 'COMPLETED',
    ...patch,
  });
  const proof = (patch = {}, kind: 'deposits' | 'payouts' = 'deposits') =>
    parser.normalizeCallback(kind, {
      [kind === 'deposits' ? 'depositId' : 'payoutId']: row.orderNumber,
      status: 'COMPLETED',
      amount: '1500',
      currency: 'CDF',
      clientReferenceId: row.reference,
      ...patch,
    });

  beforeEach(() => {
    row = {
      id: 'payment',
      provider: PaymentProvider.PAWAPAY,
      orderNumber: id,
      reference: 'TESTREF',
      status: PaymentStatus.INITIATED,
      amount: 1500,
      currency: 'CDF',
      purpose: PaymentPurpose.WALLET_TOP_UP,
      relatedEntityType: 'wallet_top_up',
      relatedEntityId: 'user-test',
      userId: 'user-test',
      rawCheckResponse: null,
    } as PaymentTransaction;
    const manager = {
      findOne: jest.fn(async () => ({ ...row })),
      save: jest.fn(async (_entity, value) => {
        row = { ...value };
        return { ...row };
      }),
    };
    repo = {
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => {
        row = { id: 'payment', ...value };
        return { ...row };
      }),
      findOne: jest.fn(async () => ({ ...row })),
      manager: { transaction: jest.fn((run) => run(manager)) },
    };
    pawa = {
      isConfigured: () => true,
      normalizeCallback: parser.normalizeCallback.bind(parser),
      isCompleted: parser.isCompleted.bind(parser),
      isFailed: parser.isFailed.bind(parser),
      checkDeposit: jest.fn(async () => proof()),
      checkPayout: jest.fn(async () => proof({}, 'payouts')),
      initiateDeposit: jest.fn(async () => ({
        accepted: true,
        status: 'ACCEPTED',
        raw: {},
      })),
      initiatePayout: jest.fn(async () => ({
        accepted: true,
        status: 'ACCEPTED',
        raw: {},
      })),
    };
    flex = {
      initiatePayment: jest.fn(),
      initiatePayout: jest.fn(),
      isSuccessfulCode: (code) => code === '0',
    };
    const registry = new PaymentSettlementRegistry();
    settle = jest.fn(async () => undefined);
    Object.values(PaymentPurpose).forEach((purpose) =>
      registry.register(purpose, settle),
    );
    service = new PaymentsService(repo, config, flex, pawa, registry);
  });

  it('always verifies callbacks even when the old environment switch is false', async () => {
    await service.handlePawaPayCallback(
      'deposits',
      callback({ amount: '99999', currency: 'USD' }),
    );
    expect(pawa.checkDeposit).toHaveBeenCalledWith(id);
    expect(row.amount).toBe(1500);
    expect(row.status).toBe(PaymentStatus.SUCCEEDED);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it.each([
    PaymentPurpose.TRIP_BOOKING,
    PaymentPurpose.SUBSCRIPTION_PRO,
    PaymentPurpose.WALLET_TOP_UP,
    PaymentPurpose.DRIVER_PAYOUT,
    PaymentPurpose.REFERRAL_PAYOUT,
    PaymentPurpose.WALLET_PAYOUT,
  ])(
    'validates amount and currency for %s, not just topups',
    async (purpose) => {
      row.purpose = purpose;
      const payout = purpose.endsWith('payout');
      const kind = payout ? 'payouts' : 'deposits';
      (payout ? pawa.checkPayout : pawa.checkDeposit).mockImplementation(
        async () => proof({ amount: '1' }, kind),
      );
      await expect(
        service.handlePawaPayCallback(kind, {
          [payout ? 'payoutId' : 'depositId']: id,
          status: 'COMPLETED',
        }),
      ).rejects.toThrow('montant');
      expect(row.status).toBe(PaymentStatus.INITIATED);
      expect(settle).not.toHaveBeenCalled();
    },
  );

  it.each([
    { currency: null },
    { currency: 'USD' },
    { amount: null },
    { depositId: other },
    { clientReferenceId: 'WRONG' },
  ])('rejects mismatched provider evidence: %j', async (patch) => {
    pawa.checkDeposit.mockImplementation(async () => proof(patch));
    await expect(
      service.handlePawaPayCallback('deposits', callback()),
    ).rejects.toThrow();
    expect(settle).not.toHaveBeenCalled();
  });

  it('rejects wrong callback kind, provider, identifier and reference before HTTP', async () => {
    await expect(
      service.handlePawaPayCallback('payouts', {
        payoutId: id,
        status: 'COMPLETED',
      }),
    ).rejects.toThrow();
    await expect(
      service.handlePawaPayCallback('refunds', {
        refundId: id,
        status: 'COMPLETED',
      }),
    ).rejects.toThrow();
    await expect(
      service.handlePawaPayCallback('deposits', callback({ depositId: other })),
    ).rejects.toThrow();
    await expect(
      service.handlePawaPayCallback(
        'deposits',
        callback({ clientReferenceId: 'OTHER' }),
      ),
    ).rejects.toThrow();
    row.provider = PaymentProvider.FLEXPAY;
    await expect(
      service.handlePawaPayCallback('deposits', callback()),
    ).rejects.toThrow();
    expect(pawa.checkDeposit).not.toHaveBeenCalled();
    expect(pawa.checkPayout).not.toHaveBeenCalled();
  });

  it('rejects FlexPay callbacks targeting a PawaPay transaction', async () => {
    await expect(
      service.handleFlexPayCallback({
        reference: row.reference,
        code: '0',
        orderNumber: id,
      }),
    ).rejects.toThrow('FlexPay');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('lets the provider retry if verification or business settlement failed', async () => {
    pawa.checkDeposit.mockRejectedValueOnce(new BadGatewayException());
    await expect(
      service.handlePawaPayCallback('deposits', callback()),
    ).rejects.toThrow();
    expect(row.status).toBe(PaymentStatus.INITIATED);
    settle.mockRejectedValueOnce(new Error('ledger unavailable'));
    await expect(
      service.handlePawaPayCallback('deposits', callback()),
    ).rejects.toThrow('ledger');
    expect(row.status).toBe(PaymentStatus.SUCCEEDED);
    // Use real v2 proof to exercise the local terminal-status recovery path.
    row.rawCheckResponse = { status: 'FOUND', data: proof().raw };
    await service.checkPaymentStatus(id, row.userId!);
    expect(settle).toHaveBeenCalledTimes(2);
    expect(pawa.checkDeposit).toHaveBeenCalledTimes(2);
  });

  it('dispatches only one settlement when the worker confirms a pending PawaPay order', async () => {
    expect(await service.reconcilePayment(row.id)).toBe(true);
    expect(pawa.checkDeposit).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('never credits based on callback payload alone', () => {
    row.status = PaymentStatus.SUCCEEDED;
    row.rawCallbackPayload = proof().raw;
    expect(hasVerifiedWalletTopUpProof(row)).toBe(false);
    row.rawCheckResponse = { status: 'FOUND', data: proof().raw };
    expect(hasVerifiedWalletTopUpProof(row)).toBe(true);
  });

  it('does not acknowledge a final callback while the provider still returns NOT_FOUND', async () => {
    pawa.checkDeposit.mockResolvedValue({ status: 'NOT_FOUND' });
    await expect(
      service.handlePawaPayCallback('deposits', callback()),
    ).rejects.toThrow('vérifiée');
    expect(row.status).toBe(PaymentStatus.INITIATED);
    expect(settle).not.toHaveBeenCalled();
  });

  it('keeps the original successful proof when a later response fails', async () => {
    await service.handlePawaPayCallback('deposits', callback());
    const originalProof = row.rawCheckResponse;
    pawa.checkDeposit.mockImplementation(async () =>
      proof({ status: 'FAILED' }),
    );
    await service.handlePawaPayCallback(
      'deposits',
      callback({ status: 'FAILED' }),
    );
    expect(row.status).toBe(PaymentStatus.SUCCEEDED);
    expect(row.rawCheckResponse).toEqual(originalProof);
  });

  it.each([
    PaymentStatus.PENDING,
    PaymentStatus.INITIATED,
    PaymentStatus.FAILED,
  ])(
    'keeps a concurrent success when a stale response proposes %s',
    async (status) => {
      const stale = { ...row };
      row.status = PaymentStatus.SUCCEEDED;
      await commitPawaPayState(repo, stale, { status });
      expect(row.status).toBe(PaymentStatus.SUCCEEDED);
    },
  );

  it('requires reconciliation instead of silently acknowledging a success after final failure', async () => {
    row.status = PaymentStatus.FAILED;
    await expect(service.handlePawaPayCallback('deposits', callback())).rejects.toThrow('rapprochement');
    expect(row.status).toBe(PaymentStatus.FAILED);
    expect(settle).not.toHaveBeenCalled();
  });

  const input = {
    userId: 'user-test',
    phone: '+243891234567',
    amount: 1500,
    currency: 'CDF',
    description: 'Test payment',
    method: PaymentMethod.MOBILE_MONEY,
  };

  it.each(['deposit', 'payout'])(
    'keeps a healthy FlexPay first for a %s even if the caller asks for PawaPay',
    async (kind) => {
      const response = { code: '0', orderNumber: 'FLEX-OK', message: 'OK', raw: {} };
      flex.initiatePayment.mockResolvedValue(response);
      flex.initiatePayout.mockResolvedValue(response);
      const request = { ...input, preferredProvider: PaymentProvider.PAWAPAY };
      expect(service.listPaymentProviders()).toMatchObject({
        primary: PaymentProvider.FLEXPAY, fallback: PaymentProvider.PAWAPAY,
      });
      const result = kind === 'deposit'
        ? await service.initiatePayment(request)
        : await service.initiatePayout(request);
      expect(result).toMatchObject({ provider: PaymentProvider.FLEXPAY, orderNumber: 'FLEX-OK' });
      expect(pawa.initiateDeposit).not.toHaveBeenCalled();
      expect(pawa.initiatePayout).not.toHaveBeenCalled();
    },
  );

  it.each(['deposit', 'payout'])(
    'keeps ambiguous %s pending with its UUID and no fallback',
    async (kind) => {
      // Exercise an ambiguous PawaPay POST while the other gateway is available.
      const pawaFirst = new PaymentsService(repo, {
        get: (key: string) => key === 'PAYMENT_PRIMARY_PROVIDER' ? 'pawapay' : config.get(key),
      } as any, flex, pawa, new PaymentSettlementRegistry());
      const error = new PaymentGatewayUnavailableError(
        PaymentProvider.PAWAPAY,
        'reset',
        { uncertainDelivery: true },
      );
      pawa.initiateDeposit.mockRejectedValue(error);
      pawa.initiatePayout.mockRejectedValue(error);
      const result =
        kind === 'deposit'
          ? await pawaFirst.initiatePayment(input)
          : await pawaFirst.initiatePayout(input);
      expect(result.status).toBe(PaymentStatus.PENDING);
      expect(result.orderNumber).toMatch(/^[0-9a-f-]{36}$/);
      expect(flex.initiatePayment).not.toHaveBeenCalled();
      expect(flex.initiatePayout).not.toHaveBeenCalled();
    },
  );

  it('does not overwrite a concurrent confirmation when switching providers', async () => {
    flex.initiatePayment.mockImplementation(async () => {
      row.status = PaymentStatus.SUCCEEDED;
      row.orderNumber = 'FLEX-OK';
      row.paidAt = new Date();
      throw new PaymentGatewayUnavailableError(PaymentProvider.FLEXPAY, 'offline', { retryable: true });
    });
    await expect(service.initiatePayment(input)).resolves.toMatchObject({
      provider: PaymentProvider.FLEXPAY, status: PaymentStatus.SUCCEEDED, orderNumber: 'FLEX-OK',
    });
    expect(pawa.initiateDeposit).not.toHaveBeenCalled();
  });

  it('reserves the PawaPay UUID before sending and keeps the original reference', async () => {
    flex.initiatePayment.mockResolvedValue({
      code: '1', message: 'Invalid token', orderNumber: null, paymentUrl: null, raw: {},
    });
    pawa.initiateDeposit.mockImplementation(async ({ paymentId, clientReferenceId }) => {
      expect(row).toMatchObject({
        status: PaymentStatus.PENDING, orderNumber: paymentId,
        provider: PaymentProvider.PAWAPAY, reference: clientReferenceId,
      });
      return { accepted: true, status: 'ACCEPTED', raw: {} };
    });
    const result = await service.initiatePayment(input);
    expect(result.reference).toBe(flex.initiatePayment.mock.calls[0][0].reference);
    expect(result.callbackUrl).toMatch(/pawapay\/deposits\/callback$/);
    expect(result.orderNumber).toMatch(/^[0-9a-f-]{36}$/);
    expect(pawa.initiateDeposit).toHaveBeenCalledTimes(1);
  });

  it.each(['ECONNABORTED', 'ECONNRESET', 'HTTP502'])(
    'keeps %s on FlexPay, routes only the next deposit to PawaPay', async code => {
      flex.initiatePayment.mockRejectedValue(flexPaySubmissionError({
        isAxiosError: true, code, response: code === 'HTTP502' ? { status: 502 } : undefined,
      }, 'indisponible'));
      const first = await service.initiatePayment(input);
      expect(first).toMatchObject({ provider: PaymentProvider.FLEXPAY, status: PaymentStatus.PENDING });
      expect(pawa.initiateDeposit).not.toHaveBeenCalled();
      const second = await service.initiatePayment(input);
      expect(second.provider).toBe(PaymentProvider.PAWAPAY);
      expect(second.reference).not.toBe(first.reference);
      expect(flex.initiatePayment).toHaveBeenCalledTimes(1);
      expect(pawa.initiateDeposit).toHaveBeenCalledTimes(1);
    });

  it.each(['Solde insuffisant', 'Client absent', 'Token invalide pour ce client'])(
    'never retries a business refusal (%s)', async message => {
      flex.initiatePayment.mockResolvedValue({ code: '1', orderNumber: null, message, raw: {} });
      await expect(service.initiatePayment(input)).rejects.toThrow();
      expect(pawa.initiateDeposit).not.toHaveBeenCalled();
      expect(row.status).toBe(PaymentStatus.FAILED);
    });

  it.each(['PAWAPAY_PAYOUTS_ENABLED', 'PAWAPAY_RECONCILIATION_ENABLED'])(
    'does not route new payouts when %s is off', async flag => {
      const disabled = { get: key => key === flag ? 'false' : config.get(key) };
      const instance = new PaymentsService(repo, disabled as any, flex, pawa, new PaymentSettlementRegistry());
      flex.initiatePayout.mockRejectedValue(new FlexPayPayoutPreparationError('Unavailable'));
      await expect(instance.initiatePayout(input)).rejects.toThrow('Unavailable');
      expect(pawa.initiatePayout).not.toHaveBeenCalled();
      expect(row.status).toBe(PaymentStatus.FAILED);
    });

  it('keeps a busy acknowledgement with FlexPay, including its order number', async () => {
    flex.initiatePayout.mockResolvedValue({
      code: '1', status: '0XX1', orderNumber: 'BUSY', pending: true, raw: {},
    });
    await expect(service.initiatePayout(input)).resolves.toMatchObject({
      provider: PaymentProvider.FLEXPAY, status: PaymentStatus.PENDING, orderNumber: 'BUSY',
    });
    expect(pawa.initiatePayout).not.toHaveBeenCalled();
    await expect(service.initiatePayout(input)).resolves.toMatchObject({ provider: PaymentProvider.PAWAPAY });
    expect(pawa.initiatePayout).toHaveBeenCalledTimes(1);
  });

  it('routes new driver transfers only after an ambiguous payout', async () => {
    flex.initiatePayout.mockRejectedValueOnce(flexPaySubmissionError(
      { isAxiosError: true, code: 'ETIMEDOUT' }, 'timeout',
    ));
    const pending = await service.initiatePayout(input);
    expect(pending.status).toBe(PaymentStatus.PENDING);
    expect(pawa.initiatePayout).not.toHaveBeenCalled();
    await expect(service.initiatePayout(input)).resolves.toMatchObject({
      provider: PaymentProvider.PAWAPAY, status: PaymentStatus.INITIATED,
    });
    expect(flex.initiatePayout).toHaveBeenCalledTimes(1);
    expect(pawa.initiatePayout).toHaveBeenCalledTimes(1);
  });

  it('can switch a driver transfer if FlexPay authentication was unavailable', async () => {
    flex.initiatePayout.mockRejectedValue(new FlexPayPayoutPreparationError());
    const result = await service.initiatePayout(input);
    expect(result.provider).toBe(PaymentProvider.PAWAPAY);
    expect(result.callbackUrl).toMatch(/pawapay\/payouts\/callback$/);
    expect(pawa.initiatePayout).toHaveBeenCalledTimes(1);
  });

  describe('a request outside the pawaPay operator limits', () => {
    const message = amountOutOfRangeMessage('VODACOM_MPESA_COD', 'CDF', 1000, 1000000);
    const rejection = () => new PaymentRequestRejectedError(
      PaymentProvider.PAWAPAY, 'PAYMENT_AMOUNT_OUT_OF_RANGE', message, { allowsFailover: true },
    );
    const only = (enabled: string) => new PaymentsService(repo, {
      get: (key: string) =>
        key === 'PAYMENT_ENABLED_PROVIDERS' ? enabled
          : key === 'PAYMENT_PRIMARY_PROVIDER' ? 'pawapay' : config.get(key),
    } as any, flex, pawa, new PaymentSettlementRegistry());

    it('fails the payout and stores the limits, not a Mobile Money account problem', async () => {
      pawa.initiatePayout.mockRejectedValue(rejection());
      const instance = only('pawapay');
      const error = await instance.initiatePayout(input).catch((e) => e);
      expect(error.getStatus()).toBe(400);
      expect(row).toMatchObject({ status: PaymentStatus.FAILED, providerMessage: message });
      expect(instance.getClientPaymentMessage(row)).toBe(message);
    });

    it('stores the same explanation for a deposit', async () => {
      pawa.initiateDeposit.mockRejectedValue(rejection());
      const instance = only('pawapay');
      await expect(instance.initiatePayment(input)).rejects.toMatchObject({ message });
      expect(row).toMatchObject({
        status: PaymentStatus.FAILED, providerMessage: message,
        providerStatusCode: 'PAYMENT_AMOUNT_OUT_OF_RANGE',
      });
      expect(instance.getClientPaymentMessage(row)).toBe(message);
    });

    it('still lets the other configured gateway take the request', async () => {
      pawa.initiatePayout.mockRejectedValue(rejection());
      flex.initiatePayout.mockResolvedValue({ code: '0', orderNumber: 'FLEX', raw: {} });
      await expect(only('pawapay,flexpay').initiatePayout(input)).resolves.toMatchObject({
        provider: PaymentProvider.FLEXPAY, status: PaymentStatus.INITIATED,
      });
    });
  });

  it('never returns provider payloads or webhook addresses to a client', () => {
    const stored = { ...row, callbackUrl: 'https://api.invalid/callback',
      rawInitiationResponse: { a: 1 }, rawCallbackPayload: { b: 1 }, rawCheckResponse: { c: 1 } };
    const result = service.formatPaymentForClient(stored);
    expect(result).toMatchObject({ id: row.id, reference: row.reference, orderNumber: row.orderNumber });
    for (const key of ['callbackUrl', 'rawInitiationResponse', 'rawCallbackPayload', 'rawCheckResponse'])
      expect(result).not.toHaveProperty(key);
    // Settlement still reads these proofs on the stored row.
    expect(stored.rawCheckResponse).toEqual({ c: 1 });
  });

  it('allows FlexPay to PawaPay fallback only after a proven pre-processing rejection', async () => {
    flex.initiatePayment.mockRejectedValue(
      new PaymentGatewayUnavailableError(
        PaymentProvider.FLEXPAY,
        'not configured',
        { retryable: true },
      ),
    );
    const result = await service.initiatePayment(input);
    expect(result.provider).toBe(PaymentProvider.PAWAPAY);
    expect(result.status).toBe(PaymentStatus.INITIATED);
    expect(pawa.initiateDeposit).toHaveBeenCalledTimes(1);
  });
});
