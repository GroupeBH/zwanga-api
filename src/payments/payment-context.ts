import { IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateIf } from 'class-validator';
import type { Repository } from 'typeorm';
import { PaymentTransaction } from './entities/payment-transaction.entity';

export class PaymentContextDto {
  @IsIn(['booking', 'subscription'])
  kind: 'booking' | 'subscription';

  @ValidateIf(value => value.kind === 'booking') @IsUUID()
  bookingId?: string;

  @IsOptional() @IsString() @MaxLength(120)
  reference?: string;

  @IsOptional() @IsUUID()
  tripId?: string;

  @IsOptional() @IsUUID()
  transactionId?: string;
}

const RECENT_PENDING_MS = 30 * 60 * 1000;

/** Read-only, account-scoped lookup. Never returns provider payloads to the controller. */
export async function loadPaymentContext(repository: Repository<PaymentTransaction>, userId: string,
  context: PaymentContextDto, now = Date.now()): Promise<PaymentTransaction[]> {
  const query = repository.createQueryBuilder('entry').where('entry.userId = :userId', { userId });
  if (context.kind === 'booking') {
    const identifiers = [context.bookingId, context.tripId, context.reference, context.transactionId].filter(Boolean);
    query.andWhere('entry.purpose = :purpose', { purpose: 'trip_booking' })
      .andWhere('(entry.relatedEntityId IN (:...identifiers) OR entry.reference IN (:...identifiers) OR entry.orderNumber IN (:...identifiers))', { identifiers });
    return query.orderBy('entry.createdAt', 'DESC').addOrderBy('entry.id', 'DESC').take(1).getMany();
  }
  query.andWhere('entry.purpose = :purpose', { purpose: 'subscription_pro' })
    .andWhere('entry.status IN (:...statuses)', { statuses: ['pending', 'initiated'] })
    .andWhere('entry.createdAt >= :since', { since: new Date(now - RECENT_PENDING_MS) })
    .andWhere('entry.orderNumber IS NOT NULL');
  // An operator's message alone cannot release an in-flight payment.
  return query.orderBy('entry.createdAt', 'DESC').addOrderBy('entry.id', 'DESC').take(1).getMany();
}
