import {
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { RedisService } from '../common/services/redis.service';

// One short window per stored deposit, never per client-supplied order number.
// A provider retry after this window and the authenticated recovery path remain available.
const RETRY_SECONDS = 5;

export async function claimUnboundDepositCheck(
  redis: RedisService | undefined,
  paymentId: string,
) {
  let claimed: string | null;
  try {
    if (!redis) throw new Error('Unavailable');
    claimed = await redis
      .getClient()
      .set('payments:flexpay:unbound-check:v1:' + paymentId, '1', {
        NX: true,
        EX: RETRY_SECONDS,
      });
  } catch {
    throw new ServiceUnavailableException(
      'Vérification temporairement indisponible. Réessayez.',
    );
  }
  if (!claimed) {
    throw new HttpException(
      {
        code: 'PAYMENT_CHECK_IN_PROGRESS',
        message: 'Vérification en cours. Réessayez dans quelques secondes.',
        retryAfterSeconds: RETRY_SECONDS,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
