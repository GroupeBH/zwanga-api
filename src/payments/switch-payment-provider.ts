import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Repository } from 'typeorm';
import {
  PaymentProvider,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';

/** Claim a proven-safe retry without overwriting an intervening confirmation.
 * Release the lock before contacting either provider. */
export function switchPaymentProvider(
  repository: Repository<PaymentTransaction>,
  previous: PaymentTransaction,
  next: PaymentProvider,
  callbackUrl: string,
) {
  return repository.manager.transaction(async (manager) => {
    const current = await manager.findOne(PaymentTransaction, {
      where: { id: previous.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!current)
      throw new ConflictException('Transaction de paiement introuvable');
    if (
      current.status !== PaymentStatus.PENDING ||
      current.provider !== previous.provider ||
      current.provider === next ||
      current.reference !== previous.reference ||
      current.userId !== previous.userId ||
      current.phone !== previous.phone ||
      current.currency !== previous.currency ||
      Number(current.amount) !== Number(previous.amount) ||
      current.purpose !== previous.purpose ||
      current.relatedEntityId !== previous.relatedEntityId ||
      current.orderNumber !== previous.orderNumber ||
      (current.provider === PaymentProvider.FLEXPAY && current.orderNumber) ||
      current.paidAt ||
      current.paymentUrl ||
      current.providerReference ||
      current.providerStatusCode ||
      current.rawCheckResponse ||
      current.rawCallbackPayload ||
      current.rawInitiationResponse
    )
      return { switched: false, payment: current };

    current.provider = next;
    current.orderNumber =
      next === PaymentProvider.PAWAPAY ? randomUUID() : null;
    current.providerMessage = null;
    current.callbackUrl = callbackUrl;
    const payment = await manager.save(PaymentTransaction, current);
    return { switched: true, payment };
  });
}
