import type { PaymentTransaction } from './entities/payment-transaction.entity';

export type ClientPaymentTransaction = Omit<
  PaymentTransaction,
  | 'callbackUrl'
  | 'rawInitiationResponse'
  | 'rawCallbackPayload'
  | 'rawCheckResponse'
>;

/** Provider payloads and webhook addresses are for settlement only, never for an API response. */
export function toClientPayment(
  payment: PaymentTransaction,
): ClientPaymentTransaction {
  const {
    callbackUrl: _callbackUrl,
    rawInitiationResponse: _rawInitiationResponse,
    rawCallbackPayload: _rawCallbackPayload,
    rawCheckResponse: _rawCheckResponse,
    ...safe
  } = payment;
  return safe;
}
