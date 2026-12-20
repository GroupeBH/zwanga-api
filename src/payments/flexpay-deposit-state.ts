import { BadRequestException, NotFoundException } from '@nestjs/common';
import { logCommittedReview, requirePaymentReview } from './payment-review.repository';
import { Repository } from 'typeorm';
import {
  PaymentProvider,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';
import { hasVerifiedWalletTopUpProof } from './wallet-topup-proof';

/** HTTP has already finished. Merge only provider fields under the payment lock. */
export async function commitFlexPayDepositState(
  repository: Repository<PaymentTransaction>,
  candidate: PaymentTransaction,
  initiation = false,
): Promise<PaymentTransaction> {
  let flagged = false;
  const saved = await repository.manager.transaction(async (manager) => {
    const current = await manager.findOne(PaymentTransaction, {
      where: { id: candidate.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!current) throw new NotFoundException('Paiement introuvable');
    if (!initiation && (!current.orderNumber || current.orderNumber !== candidate.orderNumber)) {
      throw new BadRequestException('Une vérification ne peut pas créer ou changer la commande FlexPay');
    }
    if (
      current.provider !== PaymentProvider.FLEXPAY ||
      current.reference !== candidate.reference ||
      (current.orderNumber &&
        candidate.orderNumber &&
        current.orderNumber !== candidate.orderNumber)
    ) {
      throw new BadRequestException('La tentative de paiement a changé');
    }
    if (
      current.status === PaymentStatus.SUCCEEDED &&
      (initiation ||
        candidate.status !== PaymentStatus.SUCCEEDED ||
        hasVerifiedWalletTopUpProof(current))
    )
      return current;
    if ([PaymentStatus.FAILED, PaymentStatus.CANCELLED].includes(current.status)) {
      // A verified debit can arrive after the customer has already paid again.
      // Keep the original terminal state until an operator reconciles both attempts.
      if (!initiation && candidate.status === PaymentStatus.SUCCEEDED) {
        flagged = await requirePaymentReview(manager, current.id, 'FLEXPAY_LATE_SUCCESS');
      }
      return current;
    }
    Object.assign(current, {
      status: candidate.status,
      providerStatusCode: candidate.providerStatusCode,
      providerMessage: candidate.providerMessage,
      providerReference:
        candidate.providerReference ?? current.providerReference,
      orderNumber: candidate.orderNumber ?? current.orderNumber,
      rawCheckResponse: candidate.rawCheckResponse ?? current.rawCheckResponse,
      rawCallbackPayload:
        candidate.rawCallbackPayload ?? current.rawCallbackPayload,
      paidAt: current.paidAt ?? candidate.paidAt,
      ...(initiation
        ? {
            rawInitiationResponse:
              candidate.rawInitiationResponse ?? current.rawInitiationResponse,
            paymentUrl: candidate.paymentUrl ?? current.paymentUrl,
          }
        : {}),
    });
    return manager.save(PaymentTransaction, current);
  });
  if (flagged) logCommittedReview(saved.id, 'FLEXPAY_LATE_SUCCESS');
  return saved;
}
