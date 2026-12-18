import { PaymentProvider } from './entities/payment-transaction.entity';
import { flexPaySubmissionError } from './flexpay-availability';
import { PaymentFailover } from './payment-failover';
import { PaymentGatewayUnavailableError } from './payment-provider.policy';
import { PaymentRequestRejectedError } from './payment-request-rejection';

const flex = PaymentProvider.FLEXPAY;
const pawa = PaymentProvider.PAWAPAY;
const providers = [flex, pawa];

describe('Mobile Money routing', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    'EAI_AGAIN',
    'ENOTFOUND',
    'ECONNREFUSED',
    'ENETUNREACH',
    'EHOSTUNREACH',
  ])('switches after %s only with no HTTP response', async (code) => {
    const router = new PaymentFailover();
    const error = { isAxiosError: true, code };
    expect(
      await router.maySwitch(
        'deposits',
        flex,
        flexPaySubmissionError(error, 'offline'),
      ),
    ).toBe(true);
    expect(
      await router.maySwitch(
        'deposits',
        flex,
        flexPaySubmissionError(
          { ...error, response: { status: 502 } },
          'uncertain',
        ),
      ),
    ).toBe(false);
  });

  it('shares only a TTL flag with another replica, scoped to payouts', async () => {
    const flags = new Map<string, boolean>();
    const redis = {
      get: jest.fn((key: string) => Promise.resolve(flags.get(key))),
      set: jest.fn((key: string, value: boolean) => {
        flags.set(key, value);
        return Promise.resolve();
      }),
    };
    const primary = new PaymentFailover(redis as any);
    const replica = new PaymentFailover(redis as any);
    const error = flexPaySubmissionError(
      { isAxiosError: true, code: 'ETIMEDOUT' },
      'timeout',
    );
    expect(await primary.maySwitch('payouts', flex, error)).toBe(false);
    expect(redis.set).toHaveBeenCalledWith(
      'payments:failover:flexpay:payouts',
      true,
      60,
    );
    expect(await replica.order('payouts', providers)).toEqual([pawa, flex]);
    expect(await replica.order('deposits', providers)).toEqual(providers);
    expect(await replica.order('payouts', [flex])).toEqual([flex]);
    expect(await replica.order('payouts', [pawa])).toEqual([pawa]);
    flags.clear();
    expect(await replica.order('payouts', providers)).toEqual(providers);
  });

  it('returns to FlexPay after 60 seconds even if Redis failed', async () => {
    jest.useFakeTimers();
    const redis = {
      get: jest.fn().mockRejectedValue(new Error('offline')),
      set: jest.fn().mockRejectedValue(new Error('offline')),
    };
    const router = new PaymentFailover(redis);
    await router.maySwitch(
      'deposits',
      flex,
      flexPaySubmissionError({}, 'timeout'),
    );
    expect(await router.order('deposits', providers)).toEqual([pawa, flex]);
    jest.advanceTimersByTime(60001);
    expect(await router.order('deposits', providers)).toEqual(providers);
  });

  it('switches a correctable request without marking a gateway unavailable', async () => {
    const router = new PaymentFailover();
    const rejected = (provider: PaymentProvider, allowsFailover: boolean) =>
      new PaymentRequestRejectedError(
        provider,
        'PAYMENT_AMOUNT_OUT_OF_RANGE',
        'limits',
        { allowsFailover },
      );
    expect(await router.maySwitch('payouts', pawa, rejected(pawa, true))).toBe(true);
    expect(await router.maySwitch('payouts', pawa, rejected(pawa, false))).toBe(false);
    expect(await router.maySwitch('payouts', flex, rejected(pawa, true))).toBe(false);
    expect(await router.order('payouts', providers)).toEqual(providers);
  });

  it('does not claim another provider for a wrong provider, SQL error or ambiguous response', async () => {
    const router = new PaymentFailover();
    for (const error of [
      new Error('SQL'),
      new PaymentGatewayUnavailableError(pawa, 'other', { retryable: true }),
      new PaymentGatewayUnavailableError(flex, 'ambiguous', {
        retryable: true,
        uncertainDelivery: true,
      }),
    ])
      expect(await router.maySwitch('payouts', flex, error)).toBe(false);
  });
});
