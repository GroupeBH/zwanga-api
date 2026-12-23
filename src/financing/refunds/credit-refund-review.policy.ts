import { BadRequestException, ConflictException } from '@nestjs/common';
import { minor } from '../shared/money';

export function reviewReason(reason: string): string {
  if (
    typeof reason !== 'string' ||
    reason.trim().length < 10 ||
    reason.length > 1000
  )
    throw new BadRequestException(
      'Une justification de 10 à 1000 caractères est requise.',
    );
  return reason.trim();
}

export function assertReviewAmounts(
  refund: string,
  relief: string,
  borrowerPaid: string,
  remaining: string,
) {
  if (minor(refund) > BigInt(borrowerPaid) || minor(relief) > BigInt(remaining))
    throw new ConflictException(
      'Montants supérieurs aux paiements du conducteur ou à la dette restante.',
    );
}
