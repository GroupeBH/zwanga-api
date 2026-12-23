import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { isUUID, validateSync } from 'class-validator';
import { AdminDirectPayoutDto } from '../admin/dto/admin-direct-payout.dto';
import { AdminWalletAdjustmentDto } from '../admin/dto/admin-wallet.dto';
import { AwardFieldBonusDto } from '../partners/field-performance.dto';
import {
  ClosePayoutIncidentDto,
  ResolveDriverPayoutDto,
} from '../driver-settlements/dto/driver-payout-recovery.dto';
import { RetryPayoutDto } from '../payments/dto/retry-payout.dto';
import { normalizePayoutPhone } from '../payments/payout-policy';
import { FinanceAction } from './finance-actions';
import { PawaPayCreateRefundDto } from '../payments/dto/pawapay-operations.dto';

const schemas: Record<FinanceAction, ClassConstructor<object>> = {
  direct_payout: AdminDirectPayoutDto,
  pawapay_refund: PawaPayCreateRefundDto,
  pawapay_refund_retry: PawaPayCreateRefundDto,
  driver_payout_retry: RetryPayoutDto,
  referral_withdrawal_retry: RetryPayoutDto,
  wallet_adjustment: AdminWalletAdjustmentDto,
  field_performance_bonus: AwardFieldBonusDto,
  driver_payout_resolve: ResolveDriverPayoutDto,
  driver_payout_close: ClosePayoutIncidentDto,
};

/** Bind the exact destination, amount, idempotency key and evidence, never the OTP. */
export function financeIntent(
  action: FinanceAction,
  payload: unknown,
  targetId?: string,
): string {
  if (
    !payload ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    !Object.hasOwn(schemas, action)
  )
    throw new BadRequestException('Opération financière invalide.');
  const dto = plainToInstance(schemas[action], payload);
  if (validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).length)
    throw new BadRequestException(
      'Paramètres de confirmation financière invalides.',
    );
  const hasTarget = !['direct_payout', 'field_performance_bonus', 'pawapay_refund'].includes(
    action,
  );
  if (hasTarget ? !isUUID(targetId) : Boolean(targetId))
    throw new BadRequestException('Cible financière invalide.');
  let fields: unknown[];
  if (dto instanceof PawaPayCreateRefundDto) {
    if (action === 'pawapay_refund_retry' && targetId?.toLowerCase() !== dto.refundId.toLowerCase())
      throw new BadRequestException('Remboursement incohérent.');
    fields = [dto.paymentTransactionId.toLowerCase(), dto.refundId.toLowerCase(),
      dto.amount, dto.reason, dto.businessReversalReference ?? null];
  } else if (dto instanceof AdminDirectPayoutDto) {
    fields = [
      dto.idempotencyKey.toLowerCase(),
      normalizePayoutPhone(dto.phone),
      dto.amount,
      dto.currency,
      dto.reason,
      dto.confirmed,
    ];
  } else if (dto instanceof AdminWalletAdjustmentDto) {
    fields = [
      targetId!.toLowerCase(),
      dto.requestId.toLowerCase(),
      dto.amount,
      dto.reason,
    ];
  } else if (dto instanceof AwardFieldBonusDto) {
    fields = [dto.period, dto.userId.toLowerCase(), dto.amountTokens, dto.note];
  } else if (dto instanceof ClosePayoutIncidentDto) {
    fields = [targetId!.toLowerCase(), dto.reason, dto.evidenceReference];
  } else if (dto instanceof RetryPayoutDto) {
    fields = [
      targetId!.toLowerCase(),
      dto.reason,
      dto.expectedReference,
      dto.evidenceReference,
      dto.confirmedNotPaid,
      dto.confirmedNotReceived,
    ];
  } else {
    const resolve = dto as ResolveDriverPayoutDto;
    fields = [
      targetId!.toLowerCase(),
      resolve.reason,
      resolve.expectedReference,
      resolve.evidenceReference,
      resolve.confirmedNotPaid,
    ];
  }
  return createHash('sha256')
    .update(JSON.stringify([action, ...fields]))
    .digest('hex');
}
