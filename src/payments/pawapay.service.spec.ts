import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { of, throwError } from 'rxjs';
import { generateKeyPairSync } from 'node:crypto';
import { PawaPayService } from './pawapay.service';
import { signPawaPayRequest, verifyPawaPayCallback } from './pawapay-signature';
import {
  canFailoverPaymentProvider,
  isUncertainProviderDelivery,
} from './payment-provider.policy';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const input = {
  paymentId: id,
  phone: '+243891234567',
  amount: 1500.5,
  currency: 'CDF',
  description: 'Recharge test',
  clientReferenceId: 'TESTREF',
  operator: 'ORANGE_COD',
  operatorConfirmed: true,
};

describe('PawaPay HTTP contract (no real transactions)', () => {
  const http = { post: jest.fn(), get: jest.fn() };
  const config = {
    get: jest.fn((key: string) =>
      key === 'PAWAPAY_API_TOKEN' ? 'test-only-token' : undefined,
    ),
  };
  const service = new PawaPayService(
    http as unknown as HttpService,
    config as unknown as ConfigService,
  );
  beforeEach(() => {
    http.post.mockReset();
    http.get.mockReset();
    jest.spyOn(service, 'getActiveConfiguration').mockResolvedValue({
      countries: [
        {
          country: 'COD',
          providers: [
            {
              provider: 'ORANGE_COD',
              currencies: [
                {
                  currency: 'CDF',
                  operationTypes: [
                    {
                      operationType: 'DEPOSIT',
                      status: 'OPERATIONAL',
                      decimalsInAmount: 'TWO',
                    },
                    {
                      operationType: 'PAYOUT',
                      status: 'OPERATIONAL',
                      decimalsInAmount: 'TWO',
                    },
                  ],
                },
              ],
            },
            {
              provider: 'VODACOM_MPESA_COD',
              currencies: [
                {
                  currency: 'CDF',
                  operationTypes: [
                    {
                      operationType: 'PAYOUT',
                      status: 'OPERATIONAL',
                      decimalsInAmount: 'NONE',
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('recognizes the legacy token but requires a valid signing key in production', () => {
    const values: Record<string, string> = { PAWAPAY_TOKEN: 'test-only-token' };
    const client = new PawaPayService(http as any, { get: key => values[key] } as ConfigService);
    expect(client.isConfigured()).toBe(true);
    values.NODE_ENV = 'production';
    expect(client.isConfigured()).toBe(false);
    values.PAWAPAY_SIGNING_KEY_ID = 'TEST';
    values.PAWAPAY_SIGNING_PRIVATE_KEY_BASE64 = 'invalid';
    expect(client.isConfigured()).toBe(false);
    values.PAWAPAY_SIGNING_PRIVATE_KEY_BASE64 = Buffer.from(
      generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({
        format: 'pem', type: 'pkcs8',
      }),
    ).toString('base64');
    expect(client.isConfigured()).toBe(true);
    values.PAWAPAY_API_BASE_URL = 'https://api.sandbox.pawapay.io';
    expect(client.isConfigured()).toBe(false);
  });

  it.each(['ACCEPTED', 'DUPLICATE_IGNORED'])(
    'accepts %s without treating it as paid',
    async (status) => {
      http.post.mockReturnValue(of({ data: { depositId: id, status } }));
      const result = await service.initiateDeposit(input);
      expect(result.accepted).toBe(true);
      expect(service.isCompleted(result.status)).toBe(false);
      expect(http.post).toHaveBeenCalledWith(
        'https://api.sandbox.pawapay.io/v2/deposits',
        expect.objectContaining({
          amount: '1500.5',
          depositId: id,
          payer: {
            type: 'MMO',
            accountDetails: {
              phoneNumber: '243891234567',
              provider: 'ORANGE_COD',
            },
          },
        }),
        expect.objectContaining({ maxRedirects: 0, timeout: 30000 }),
      );
    },
  );

  it('uses the payout endpoint and recipient, without changing fractional CDF', async () => {
    http.post.mockReturnValue(
      of({ data: { payoutId: id, status: 'ACCEPTED' } }),
    );
    await service.initiatePayout(input);
    expect(http.post.mock.calls[0][0]).toContain('/v2/payouts');
    expect(http.post.mock.calls[0][1]).toMatchObject({
      payoutId: id,
      amount: '1500.5',
      recipient: { type: 'MMO' },
    });
    expect(http.post.mock.calls[0][1].payer).toBeUndefined();
  });

  it('observes the sandbox operation map and independent CDF limits before each POST', async () => {
    const client = new PawaPayService(http as unknown as HttpService, config as unknown as ConfigService);
    http.get.mockReturnValue(of({ data: { countries: [{
      country: 'COD',
      providers: [{ provider: 'ORANGE_COD', currencies: [{
        currency: 'CDF', operationTypes: {
          DEPOSIT: { status: 'OPERATIONAL', minAmount: '100', maxAmount: '2000' },
          PAYOUT: { status: 'OPERATIONAL', minAmount: '2000', maxAmount: '3000' },
        },
      }] }],
    }] } }));
    await expect(client.initiatePayout(input)).rejects.toThrow('limites');
    await expect(client.initiateDeposit({ ...input, amount: 2001 })).rejects.toThrow('limites');
    expect(http.post).not.toHaveBeenCalled();
    http.post
      .mockReturnValueOnce(of({ data: { depositId: id, status: 'ACCEPTED' } }))
      .mockReturnValueOnce(of({ data: { payoutId: other, status: 'ACCEPTED' } }));
    await expect(client.initiateDeposit(input)).resolves.toMatchObject({ accepted: true });
    await expect(client.initiatePayout({ ...input, paymentId: other, amount: 2000 }))
      .resolves.toMatchObject({ accepted: true });
    expect(http.post).toHaveBeenCalledTimes(2);
  });

  describe('requests the customer can correct', () => {
    const limits = { status: 'OPERATIONAL', minAmount: '1000', maxAmount: '1000000' };
    const configuration = (detail: Record<string, unknown>) => ({
      countries: [{ country: 'COD', providers: [{
        provider: 'VODACOM_MPESA_COD',
        currencies: [{ currency: 'CDF', operationTypes: { PAYOUT: detail, DEPOSIT: detail } }],
      }] }],
    });
    const predict = (provider: string, phoneNumber = '243813456789') =>
      of({ data: { country: 'COD', provider, phoneNumber } });
    const payout = {
      ...input, phone: '+243813456789', amount: 500,
      operator: undefined, operatorConfirmed: undefined,
    };
    const failure = (work: Promise<unknown>) => work.then(
      () => { throw new Error('expected a rejection'); },
      (error: any) => error,
    );
    const posted = () => http.post.mock.calls.map(([url]) => String(url).split('/v2/')[1]);

    beforeEach(() => {
      jest.spyOn(service, 'getActiveConfiguration').mockResolvedValue(configuration(limits));
    });

    it.each([500, 1000001])('answers 400 with the operator limits for %s CDF', async (amount) => {
      http.post.mockReturnValue(predict('VODACOM_MPESA_COD'));
      const error = await failure(service.initiatePayout({ ...payout, amount }));
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toEqual({
        code: 'PAYMENT_AMOUNT_OUT_OF_RANGE',
        message: 'Montant hors limites chez Vodacom M-Pesa : minimum 1 000 CDF, maximum 1 000 000 CDF.',
      });
      expect(isUncertainProviderDelivery(error)).toBe(false);
      expect(canFailoverPaymentProvider(error)).toBe(true);
      expect(posted()).toEqual(['predict-provider']);
    });

    it.each([1000, 1000000])('sends an amount equal to a limit: %s', async (amount) => {
      http.post
        .mockReturnValueOnce(predict('VODACOM_MPESA_COD'))
        .mockReturnValueOnce(of({ data: { payoutId: id, status: 'ACCEPTED' } }));
      await expect(service.initiatePayout({ ...payout, amount })).resolves.toMatchObject({ accepted: true });
      expect(posted()).toEqual(['predict-provider', 'payouts']);
    });

    it('does not blame the customer for an unusable configuration', async () => {
      jest.spyOn(service, 'getActiveConfiguration')
        .mockResolvedValue(configuration({ ...limits, minAmount: 'invalid' }));
      http.post.mockReturnValue(predict('VODACOM_MPESA_COD'));
      const error = await failure(service.initiatePayout(payout));
      expect(error.getStatus()).toBe(502);
      expect(canFailoverPaymentProvider(error)).toBe(true);
    });

    it('refuses an operator that does not match the number, without a financial POST', async () => {
      http.post.mockReturnValue(predict('AIRTEL_COD', '243973456789'));
      const error = await failure(service.initiateDeposit({
        ...payout, phone: '+243973456789', amount: 2000, operator: 'VODACOM_MPESA_COD',
      }));
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'PAYMENT_OPERATOR_MISMATCH',
        message: expect.stringContaining('Airtel Money'),
      });
      expect(canFailoverPaymentProvider(error)).toBe(false);
      expect(posted()).toEqual(['predict-provider']);
    });

    it('keeps the confirmed operator, as predictions can be wrong', async () => {
      http.post.mockReturnValue(of({ data: { depositId: id, status: 'ACCEPTED' } }));
      await service.initiateDeposit({
        ...payout, phone: '+243973456789', amount: 2000,
        operator: 'VODACOM_MPESA_COD', operatorConfirmed: true,
      });
      expect(posted()).toEqual(['deposits']);
      expect(http.post.mock.calls[0][1].payer.accountDetails.provider).toBe('VODACOM_MPESA_COD');
    });

    it('keeps the chosen operator when the prediction is unavailable', async () => {
      http.post
        .mockReturnValueOnce(throwError(() => ({ isAxiosError: true, message: 'timeout', code: 'ECONNABORTED' })))
        .mockReturnValueOnce(of({ data: { depositId: id, status: 'ACCEPTED' } }));
      await expect(service.initiateDeposit({
        ...payout, amount: 2000, operator: 'VODACOM_MPESA_COD',
      })).resolves.toMatchObject({ accepted: true });
      expect(posted()).toEqual(['predict-provider', 'deposits']);
      // An optional check must not use the whole request timeout.
      expect(http.post.mock.calls[0][2].timeout).toBe(5000);
      expect(http.post.mock.calls[1][2].timeout).toBe(30000);
    });

    it('identifies a number outside the DRC without calling pawaPay', async () => {
      const error = await failure(service.initiatePayout({ ...payout, phone: '+33612345678' }));
      expect(error.getResponse()).toMatchObject({ code: 'PAYMENT_PHONE_INVALID' });
      expect(canFailoverPaymentProvider(error)).toBe(false);
      expect(http.post).not.toHaveBeenCalled();
    });

    it('requires whole CDF amounts for Vodacom even if the configuration omits it', async () => {
      http.post.mockReturnValue(predict('VODACOM_MPESA_COD'));
      const error = await failure(service.initiatePayout({ ...payout, amount: 1500.5 }));
      expect(error.getResponse()).toEqual({
        code: 'PAYMENT_AMOUNT_NOT_INTEGER',
        message: 'Montant entier requis chez Vodacom M-Pesa : retirez les décimales.',
      });
      expect(canFailoverPaymentProvider(error)).toBe(true);
      expect(posted()).toEqual(['predict-provider']);
    });

    it.each([
      [undefined, 200], ['VODACOM_MPESA_COD', 200],
      [undefined, 400], ['VODACOM_MPESA_COD', 400],
    ])('reports a number pawaPay refuses (operator %s, HTTP %s)', async (operator, status) => {
      const data = { failureReason: { failureCode: 'INVALID_PHONE_NUMBER' } };
      http.post.mockReturnValue(status === 200
        ? of({ data })
        : throwError(() => ({ isAxiosError: true, message: 'Bad Request', response: { status, data } })));
      const error = await failure(service.initiateDeposit({ ...payout, amount: 2000, operator }));
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({ code: 'PAYMENT_PHONE_INVALID' });
      expect(posted()).toEqual(['predict-provider']);
    });
  });

  it('rejects unsupported precision before any financial POST', async () => {
    await expect(
      service.initiatePayout({
        ...input,
        phone: '+243811234567',
        operator: 'VODACOM_MPESA_COD',
      }),
    ).rejects.toThrow('entier');
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([
    null,
    [],
    {},
    { depositId: other, status: 'ACCEPTED' },
    { payoutId: id, status: 'ACCEPTED' },
    { depositId: id, status: 'UNKNOWN' },
  ])(
    'does not interpret a malformed initiation response as a safe failure: %j',
    async (data) => {
      http.post.mockReturnValue(of({ data }));
      const error = await service
        .initiateDeposit(input)
        .catch((e: unknown) => e);
      expect(isUncertainProviderDelivery(error)).toBe(true);
      expect(canFailoverPaymentProvider(error)).toBe(false);
    },
  );

  it.each([
    { code: 'ECONNRESET' },
    { code: 'ECONNABORTED' },
    ...[400, 401, 403, 404, 405, 415].map(status => ({ response: { status } })),
    { response: { status: 500 } },
    { response: { status: 502 } },
    { response: { status: 408 } },
    { response: { status: 429 } },
  ])('keeps ambiguous transport outcomes pending: %j', async (extra) => {
    http.post.mockReturnValue(
      throwError(() => ({
        isAxiosError: true,
        message: 'test error',
        ...extra,
      })),
    );
    const error = await service.initiatePayout(input).catch((e: unknown) => e);
    expect(isUncertainProviderDelivery(error)).toBe(true);
    expect(canFailoverPaymentProvider(error)).toBe(false);
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it('allows failover for an explicit pre-processing rejection', async () => {
    http.post.mockReturnValue(
      of({
        data: {
          depositId: id,
          status: 'REJECTED',
          failureReason: { failureCode: 'PROVIDER_TEMPORARILY_UNAVAILABLE' },
        },
      }),
    );
    const error = await service.initiateDeposit(input).catch((e: unknown) => e);
    expect(canFailoverPaymentProvider(error)).toBe(true);
    expect(isUncertainProviderDelivery(error)).toBe(false);
  });

  it('does not switch provider after an operator refusal', async () => {
    http.post.mockReturnValue(
      of({
        data: {
          depositId: id,
          status: 'REJECTED',
          failureReason: { failureCode: 'INVALID_AMOUNT' },
        },
      }),
    );
    expect((await service.initiateDeposit(input)).accepted).toBe(false);
  });

  it('unwraps a verified status response and handles NOT_FOUND separately', async () => {
    http.get
      .mockReturnValueOnce(
        of({
          data: {
            status: 'FOUND',
            data: {
              depositId: id,
              status: 'COMPLETED',
              amount: '1500.5',
              currency: 'CDF',
            },
          },
        }),
      )
      .mockReturnValueOnce(of({ data: { status: 'NOT_FOUND' } }));
    expect(await service.checkDeposit(id)).toMatchObject({
      paymentId: id,
      amount: '1500.5',
      status: 'COMPLETED',
    });
    expect(await service.checkDeposit(id)).toMatchObject({
      status: 'NOT_FOUND',
    });
  });

  it('rejects wrong operation ids in callbacks and invalid URL identifiers', async () => {
    expect(() =>
      service.normalizeCallback('deposits', {
        payoutId: id,
        status: 'COMPLETED',
      }),
    ).toThrow();
    await expect(service.checkDeposit('../payouts')).rejects.toThrow();
    expect(http.get).not.toHaveBeenCalled();
  });

  it('uses the documented predict-provider contract', async () => {
    http.post.mockReturnValue(
      of({
        data: {
          country: 'COD',
          provider: 'ORANGE_COD',
          phoneNumber: '243891234567',
        },
      }),
    );
    await expect(service.predictProvider(input.phone)).resolves.toMatchObject({
      provider: 'ORANGE_COD',
    });
    expect(http.post).toHaveBeenCalledWith(
      'https://api.sandbox.pawapay.io/v2/predict-provider',
      { phoneNumber: '243891234567' },
      expect.objectContaining({ timeout: 30000 }),
    );
  });

  it('initiates an idempotent refund with deposit id, amount and currency', async () => {
    http.post.mockReturnValue(
      of({ data: { refundId: other, status: 'ACCEPTED' } }),
    );
    const result = await service.initiateRefund({
      refundId: other,
      depositId: id,
      amount: 0.29,
      currency: 'CDF',
      clientReferenceId: 'TESTREF',
    });
    expect(result.accepted).toBe(true);
    expect(http.post).toHaveBeenCalledWith(
      'https://api.sandbox.pawapay.io/v2/refunds',
      {
        refundId: other,
        depositId: id,
        amount: '0.29',
        currency: 'CDF',
        clientReferenceId: 'TESTREF',
      },
      expect.any(Object),
    );
  });

  it.each([
    ['prime256v1', 'ecdsa-p256-sha256'],
    ['secp384r1', 'ecdsa-p384-sha384'],
  ])('signs the exact outbound body using %s', async (namedCurve, algorithm) => {
    const keys = generateKeyPairSync('ec', { namedCurve });
    const privatePem = keys.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const publicPem = keys.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const signedService = new PawaPayService(
      http as unknown as HttpService,
      {
        get: (key: string) =>
          ({
            PAWAPAY_API_TOKEN: 'test-only-token',
            PAWAPAY_SIGNING_PRIVATE_KEY_BASE64:
              Buffer.from(privatePem).toString('base64'),
            PAWAPAY_SIGNING_KEY_ID: 'ZWANGA_TEST_KEY',
          })[key],
      } as ConfigService,
    );
    jest
      .spyOn(signedService, 'getActiveConfiguration')
      .mockResolvedValue(await service.getActiveConfiguration());
    http.post.mockReturnValue(
      of({ data: { depositId: id, status: 'ACCEPTED' } }),
    );
    await signedService.initiateDeposit(input);
    const [url, body, options] = http.post.mock.calls[0];
    expect(typeof body).toBe('string');
    const headers = Object.fromEntries(
      Object.entries(options.headers).map(([name, value]) => [
        name.toLowerCase(),
        String(value),
      ]),
    );
    expect(headers['signature-input']).toContain(`alg="${algorithm}"`);
    expect(
      verifyPawaPayCallback({
        method: 'POST',
        url,
        body: Buffer.from(body),
        headers,
        publicKeyPem: publicPem,
      }),
    ).toBe('ZWANGA_TEST_KEY');
  });

  it.each(['deposits', 'payouts', 'refunds'])('verifies the signed %s callback in staging', async kind => {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privatePem = keys.privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();
    const publicPem = keys.publicKey
      .export({ type: 'spki', format: 'pem' })
      .toString();
    const verifyService = new PawaPayService(
      http as unknown as HttpService,
      {
        get: (key: string) =>
          ({
            PAWAPAY_API_TOKEN: 'test-only-token',
            NODE_ENV: 'production',
            APP_ENV: 'staging',
            PAWAPAY_API_BASE_URL: 'https://api.sandbox.pawapay.io',
            PAWAPAY_REQUIRE_SIGNED_CALLBACKS: 'false',
          })[key],
      } as ConfigService,
    );
    const rawBody = Buffer.from(
      JSON.stringify({ [kind.slice(0, -1) + 'Id']: id, status: 'COMPLETED' }),
    );
    const callbackPath = `/api/v1/payments/pawapay/${kind}/callback`;
    const headers = signPawaPayRequest(
      `https://api.zwanga.test${callbackPath}`,
      rawBody.toString(),
      privatePem,
      'PP_TEST',
    );
    http.get.mockReturnValue(of({ data: [{ id: 'PP_TEST', key: publicPem }] }));
    const request = {
      method: 'POST',
      originalUrl: callbackPath,
      rawBody,
      headers: {
        host: 'api.zwanga.test',
        ...Object.fromEntries(
          Object.entries(headers).map(([name, value]) => [
            name.toLowerCase(),
            value,
          ]),
        ),
      },
    };
    await expect(
      verifyService.verifyCallbackRequest(request as any),
    ).resolves.toBeUndefined();
    expect(http.get).toHaveBeenCalledWith(
      'https://api.sandbox.pawapay.io/v2/public-key/http',
      expect.any(Object),
    );
    const warn = jest.spyOn((verifyService as any).logger, 'warn').mockImplementation(() => {});
    await expect(
      verifyService.verifyCallbackRequest({
        ...request,
        rawBody: Buffer.from('{}'),
      } as any),
    ).rejects.toMatchObject({ status: 401 });
    expect(warn).toHaveBeenCalledWith('PAWAPAY_CALLBACK_UNAUTHORIZED');
    warn.mockRestore();
  });
});
