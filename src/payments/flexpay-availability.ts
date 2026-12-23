import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { PaymentProvider } from './entities/payment-transaction.entity';
import { PaymentGatewayUnavailableError } from './payment-provider.policy';

/** Only thrown while preparing a transfer, before the financial POST. */
export class FlexPayPayoutPreparationError extends BadRequestException {}

// The financial clients disable redirects. Only a failure to resolve the host
// or establish the connection proves that this request never reached it.
export function flexPaySubmissionError(error: unknown, message: string) {
  const status = isAxiosError(error) ? error.response?.status : undefined;
  // Customer-specific HTTP errors are not a reason to reroute all customers.
  // Their financial delivery is still uncertain.
  if (status && status < 500 && ![401, 403, 408, 429].includes(status))
    return new BadGatewayException(message);
  const notSent =
    isAxiosError(error) &&
    !error.response &&
    [
      'EAI_AGAIN',
      'ENOTFOUND',
      'ECONNREFUSED',
      'ENETUNREACH',
      'EHOSTUNREACH',
    ].includes(error.code ?? '');
  return new PaymentGatewayUnavailableError(PaymentProvider.FLEXPAY, message, {
    retryable: notSent,
    uncertainDelivery: !notSent,
  });
}

export function isFlexPayCredentialRejection(result: {
  code: string;
  orderNumber: string | null;
  paymentUrl: string | null;
  message: string | null;
}) {
  return (
    result.code === '1' &&
    !result.orderNumber &&
    !result.paymentUrl &&
    /^(?:invalid token|expired token|token (?:invalide|expiré|expired|invalid))[.!]?$/i.test(
      result.message?.trim() ?? '',
    )
  );
}
