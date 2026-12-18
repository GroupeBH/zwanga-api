import { BadRequestException, Logger } from '@nestjs/common';
import type { RedisService } from '../common/services/redis.service';
import { PaymentProvider } from './entities/payment-transaction.entity';
import { FlexPayPayoutPreparationError } from './flexpay-availability';
import {
  canFailoverPaymentProvider,
  PaymentGatewayUnavailableError,
} from './payment-provider.policy';
import { PaymentRequestRejectedError } from './payment-request-rejection';

type Operation = 'deposits' | 'payouts';
const COOLDOWN_SECONDS = 60;

/** Redis only influences the order for NEW claims. It never authorizes a replay. */
export class PaymentFailover {
  private readonly logger = new Logger(PaymentFailover.name);
  private readonly until = { deposits: 0, payouts: 0 };

  constructor(private readonly redis?: Pick<RedisService, 'get' | 'set'>) {}

  async order(kind: Operation, providers: PaymentProvider[]) {
    if (
      providers[0] !== PaymentProvider.FLEXPAY ||
      providers[1] !== PaymentProvider.PAWAPAY
    )
      return providers;
    let unavailable = this.until[kind] > Date.now();
    if (!unavailable && this.redis) {
      try {
        unavailable = (await this.redis.get<boolean>(this.key(kind))) === true;
      } catch {
        this.logger.warn(
          'Payment routing cache unavailable, using local state',
        );
      }
    }
    return unavailable
      ? [PaymentProvider.PAWAPAY, PaymentProvider.FLEXPAY]
      : providers;
  }

  async maySwitch(kind: Operation, provider: PaymentProvider, error: unknown) {
    if (
      kind === 'payouts' &&
      provider === PaymentProvider.FLEXPAY &&
      error instanceof FlexPayPayoutPreparationError
    ) {
      await this.markUnavailable(kind);
      return true;
    }
    if (
      kind === 'payouts' &&
      provider === PaymentProvider.FLEXPAY &&
      error instanceof BadRequestException
    ) {
      const response = error.getResponse();
      if (
        typeof response === 'object' &&
        'code' in response &&
        response.code === 'PAYOUT_SERVICE_UNAVAILABLE'
      ) {
        // A rejected /pay token affects future transfers only.
        await this.markUnavailable(kind);
      }
      return false;
    }
    // The gateway works: switch for this request only, without a cooldown.
    if (error instanceof PaymentRequestRejectedError)
      return error.provider === provider && canFailoverPaymentProvider(error);
    if (
      !(error instanceof PaymentGatewayUnavailableError) ||
      error.provider !== provider
    )
      return false;
    if (
      provider === PaymentProvider.FLEXPAY &&
      (error.retryable || error.uncertainDelivery)
    ) {
      await this.markUnavailable(kind);
    }
    return canFailoverPaymentProvider(error);
  }

  private key(kind: Operation) {
    return `payments:failover:flexpay:${kind}`;
  }

  async markUnavailable(kind: Operation) {
    if (this.until[kind] > Date.now()) return;
    this.until[kind] = Date.now() + COOLDOWN_SECONDS * 1000;
    this.logger.warn(
      `FlexPay ${kind} unavailable, prioritizing PawaPay for new requests for ${COOLDOWN_SECONDS}s`,
    );
    try {
      await this.redis?.set(this.key(kind), true, COOLDOWN_SECONDS);
    } catch {
      this.logger.warn('Payment routing cache unavailable, using local state');
    }
  }
}
