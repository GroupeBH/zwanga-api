import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { In, MoreThan, Repository } from 'typeorm';
import {
  Subscription,
  SubscriptionStatus,
} from '../subscriptions/entities/subscription.entity';
import { User, UserRole } from '../users/entities/user.entity';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from './entities/payment-transaction.entity';

export interface SubscriptionPaymentClaim {
  subscription: Subscription;
  payment: PaymentTransaction | null;
  created: boolean;
}

/** User -> subscription, like token purchases/settlement. No provider I/O under locks. */
export async function claimSubscriptionPayment(
  repository: Repository<PaymentTransaction>,
  draft: Subscription,
  candidate: PaymentTransaction,
): Promise<SubscriptionPaymentClaim> {
  if (
    !draft.userId ||
    candidate.userId !== draft.userId ||
    candidate.purpose !== PaymentPurpose.SUBSCRIPTION_PRO ||
    draft.status !== SubscriptionStatus.PENDING ||
    Number(candidate.amount) !== Number(draft.amount) ||
    candidate.currency !== draft.currency
  ) {
    throw new BadRequestException('Paiement incompatible avec cet abonnement');
  }
  return repository.manager.transaction(async (manager) => {
    const user = await manager.findOne(User, {
      where: { id: draft.userId },
      lock: { mode: 'pessimistic_write' },
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    if (user.role !== UserRole.DRIVER) {
      throw new BadRequestException(
        'Les abonnements premium sont réservés aux conducteurs',
      );
    }
    const active = await manager.findOne(Subscription, {
      where: {
        userId: user.id,
        status: SubscriptionStatus.ACTIVE,
        endDate: MoreThan(new Date()),
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    if (active) {
      const payment = active.paymentTransactionId
        ? await manager.findOneBy(PaymentTransaction, {
            id: active.paymentTransactionId,
            userId: user.id,
          })
        : null;
      return { subscription: active, payment, created: false };
    }
    const pending = await manager.find(Subscription, {
      where: { userId: user.id, status: SubscriptionStatus.PENDING },
      order: { createdAt: 'ASC', id: 'ASC' },
      take: 2,
    });
    if (pending.length > 1) {
      throw new ConflictException(
        'Plusieurs abonnements sont à vérifier. Contactez le support avant de repayer.',
      );
    }
    if (pending[0]) {
      const subscription = pending[0];
      // Missing linkage or old token purchases are not evidence of a failed debit.
      const payment = subscription.paymentTransactionId
        ? await manager.findOneBy(PaymentTransaction, {
            id: subscription.paymentTransactionId,
            userId: user.id,
            purpose: PaymentPurpose.SUBSCRIPTION_PRO,
          })
        : null;
      if (!payment) {
        throw new ConflictException(
          'Un abonnement est en cours de vérification. Contactez le support avant de repayer.',
        );
      }
      // Even a very old/temporarily failed payment may have been delivered.
      // Only settlement closes the subscription; never cancel it by age here.
      return { subscription, payment, created: false };
    }
    const unresolved = await manager.findOne(PaymentTransaction, {
      where: {
        userId: user.id,
        purpose: PaymentPurpose.SUBSCRIPTION_PRO,
        status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
      },
    });
    if (unresolved) {
      throw new ConflictException(
        'Un paiement Pro est déjà en cours. Vérifiez son statut avant de repayer.',
      );
    }
    const subscription = await manager.save(Subscription, draft);
    candidate.relatedEntityType = 'subscription';
    candidate.relatedEntityId = subscription.id;
    const payment = await manager.save(PaymentTransaction, candidate);
    subscription.paymentTransactionId = payment.id;
    subscription.paymentReference = payment.reference;
    await manager.save(Subscription, subscription);
    return { subscription, payment, created: true };
  });
}
