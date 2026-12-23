import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import {
  PaymentProvider,
  PaymentPurpose,
  PaymentTransaction,
} from './entities/payment-transaction.entity';
import { FlexPayCheckTransactionResult } from './flexpay.service';
import { assertFlexPayDepositEvidence } from './flexpay-deposit-evidence';

const deposits = new Set<string>([
  PaymentPurpose.GENERIC,
  PaymentPurpose.SUBSCRIPTION_PRO,
  PaymentPurpose.TRIP_BOOKING,
  PaymentPurpose.WALLET_TOP_UP,
]);

export function assertRecoverableDeposit(
  payment: PaymentTransaction,
  order: string,
): void {
  if (
    payment.provider !== PaymentProvider.FLEXPAY ||
    !deposits.has(payment.purpose) ||
    typeof order !== 'string' ||
    !order ||
    order.length > 120 ||
    !/^[!-~]+$/.test(order) ||
    (payment.orderNumber && payment.orderNumber !== order)
  ) {
    throw new BadRequestException(
      'Commande incompatible avec ce dépôt FlexPay',
    );
  }
}

/** A callback/operator supplies a hint, never evidence. Only the authenticated
 * provider check may bind it. The order-in-reference fallback is NOT sufficient
 * here: it proves an order exists, not which merchant payment it belongs to. */
export async function bindVerifiedDepositOrder(
  repository: Repository<PaymentTransaction>,
  paymentId: string,
  order: string,
  check: FlexPayCheckTransactionResult,
): Promise<PaymentTransaction> {
  try {
    return await repository.manager.transaction(async (manager) => {
      const payment = await manager.findOne(PaymentTransaction, {
        where: { id: paymentId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!payment)
        throw new NotFoundException('Transaction de paiement introuvable');
      assertRecoverableDeposit(payment, order);
      if (
        check.code !== '0' ||
        !check.transaction ||
        check.transaction.reference !== payment.reference ||
        check.transaction.orderNumber !== order
      ) {
        throw new BadRequestException(
          'Référence marchande FlexPay non confirmée',
        );
      }
      // Require full monetary evidence even for a still-pending provider order.
      assertFlexPayDepositEvidence(
        { ...payment, orderNumber: order },
        check.transaction,
        true,
      );
      if (payment.orderNumber) return payment;
      payment.orderNumber = order;
      payment.rawCheckResponse = check.raw;
      // No financial state transition here; the usual verified settlement follows.
      return manager.save(PaymentTransaction, payment);
    });
  } catch (error) {
    if (
      (error as { driverError?: { code?: string } }).driverError?.code ===
      '23505'
    ) {
      throw new ConflictException(
        'Cette commande FlexPay est déjà liée à un paiement',
      );
    }
    throw error;
  }
}
