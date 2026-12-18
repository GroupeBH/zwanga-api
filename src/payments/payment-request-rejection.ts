import { BadRequestException } from '@nestjs/common';
import { PaymentProvider } from './entities/payment-transaction.entity';

export type PaymentRequestRejectionCode =
  | 'PAYMENT_AMOUNT_OUT_OF_RANGE'
  | 'PAYMENT_AMOUNT_NOT_INTEGER'
  | 'PAYMENT_OPERATOR_MISMATCH'
  | 'PAYMENT_PHONE_INVALID';

/** The customer can correct this request. No financial order has been sent. */
export class PaymentRequestRejectedError extends BadRequestException {
  readonly provider: PaymentProvider;
  readonly allowsFailover: boolean;

  constructor(
    provider: PaymentProvider,
    readonly code: PaymentRequestRejectionCode,
    message: string,
    options?: { allowsFailover?: boolean },
  ) {
    super({ code, message });
    this.name = 'PaymentRequestRejectedError';
    this.provider = provider;
    this.allowsFailover = options?.allowsFailover ?? false;
  }
}

const OPERATOR_LABELS: Record<string, string> = {
  VODACOM_MPESA_COD: 'Vodacom M-Pesa',
  ORANGE_COD: 'Orange Money',
  AIRTEL_COD: 'Airtel Money',
};
const RANGE_PREFIX = 'Montant hors limites chez ';
const INTEGER_PREFIX = 'Montant entier requis chez ';
const OPERATOR_PREFIX = 'Ce numéro semble appartenir à ';

const operatorLabel = (operator: string) =>
  OPERATOR_LABELS[operator] ?? 'cet opérateur';

function money(amount: number, currency: string): string {
  // Plain spaces: the text is stored, logged and displayed by several clients.
  const value = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })
    .format(amount)
    .replace(/\s/g, ' ');
  return `${value} ${currency}`;
}

export function amountOutOfRangeMessage(
  operator: string,
  currency: string,
  min: number | null,
  max: number | null,
): string {
  const bounds = [
    min === null ? null : `minimum ${money(min, currency)}`,
    max === null ? null : `maximum ${money(max, currency)}`,
  ].filter(Boolean);
  return `${RANGE_PREFIX}${operatorLabel(operator)} : ${bounds.join(', ')}.`;
}

export const integerAmountMessage = (operator: string) =>
  `${INTEGER_PREFIX}${operatorLabel(operator)} : retirez les décimales.`;

export const operatorMismatchMessage = (predicted: string) =>
  `${OPERATOR_PREFIX}${operatorLabel(predicted)}. Vérifiez l’opérateur choisi.`;

/** Stored messages are translated again on each read, so they must be recognizable. */
export function isPaymentRequestRejectionMessage(message: string): boolean {
  return [RANGE_PREFIX, INTEGER_PREFIX, OPERATOR_PREFIX].some((prefix) =>
    message.startsWith(prefix),
  );
}
