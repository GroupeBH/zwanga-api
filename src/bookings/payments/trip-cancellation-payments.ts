import { ConflictException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { Booking, BookingPaymentStatus } from '../entities/booking.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import { User } from '../../users/entities/user.entity';
import {
  WalletAccount,
  WalletAccountType,
} from '../../wallet/entities/wallet-account.entity';

/** Must only use the supplied manager; no provider, cache or push calls. */
export type RefundBookingTokens = (
  booking: Booking,
  manager: EntityManager,
) => Promise<boolean>;

export function assertCancellationPaymentSupported(booking: Booking): void {
  if (
    booking.paymentTransactionId ||
    booking.paymentReference ||
    booking.cashReceivedAt ||
    Number(booking.mixedTokenQuantity) > 0 ||
    Number(booking.mixedTokenAmount) > 0 ||
    booking.mixedPaymentAt ||
    booking.paymentStatus === BookingPaymentStatus.INITIATED ||
    (booking.paymentMode !== TripPaymentMode.POINTS &&
      (booking.paymentStatus === BookingPaymentStatus.SUCCEEDED ||
        booking.paidAt))
  )
    throw paymentReviewRequired();
}

function paymentReviewRequired() {
  return new ConflictException({
    code: 'TRIP_CANCELLATION_PAYMENT_REVIEW_REQUIRED',
    message:
      'Un règlement de ce trajet doit être vérifié par le support avant annulation. Aucune réservation n’a été annulée.',
  });
}

/** Refund only provable token debits, never erase provider/driver settlements. */
export async function refundTripCancellationTokens(
  manager: EntityManager,
  driverId: string,
  bookings: Booking[],
  refund: RefundBookingTokens,
): Promise<void> {
  if (!bookings.length) return;
  for (const booking of bookings) assertCancellationPaymentSupported(booking);
  const ids = bookings.map((b) => b.id);
  // Also detect an initiation whose provider order has not been linked yet, and
  // a legacy token debit whose paymentStatus was never saved. Booking locks are held.
  const [evidence] = await manager.query(
    `SELECT
    EXISTS (SELECT 1 FROM driver_earnings WHERE "bookingId" = ANY($1::uuid[])) AS earned,
    EXISTS (SELECT 1 FROM payment_transactions WHERE "relatedEntityType" = 'booking'
      AND "relatedEntityId" = ANY($1::text[])
      AND status IN ('pending','initiated','succeeded')) AS external,
    ARRAY(SELECT DISTINCT "relatedEntityId" FROM wallet_ledger_entries
      WHERE "relatedEntityType" = 'booking' AND "relatedEntityId" = ANY($1::uuid[])
        AND type = 'booking_payment') AS debits`,
    [ids],
  );
  if (!evidence || evidence.earned || evidence.external)
    throw paymentReviewRequired();
  const debitIds = new Set<string>(evidence.debits);
  const refundable = bookings.filter(
    (b) =>
      debitIds.has(b.id) ||
      (b.paymentMode === TripPaymentMode.POINTS &&
        (b.paymentStatus === BookingPaymentStatus.SUCCEEDED || b.paidAt)),
  );
  if (refundable.some((b) => b.paymentMode !== TripPaymentMode.POINTS))
    throw paymentReviewRequired();

  // Include the driver's cash-commission wallet BEFORE any booking update.
  // All wallets use the same user-id ordering as transfers, not booking-id order.
  const userIds = [
    ...new Set([driverId, ...refundable.map((b) => b.passengerId)]),
  ].sort();
  await manager.find(User, {
    select: { id: true },
    where: { id: In(userIds) },
    order: { id: 'ASC' },
    lock: { mode: 'for_key_share' },
  });
  for (const userId of userIds) {
    await manager
      .createQueryBuilder()
      .insert()
      .into(WalletAccount)
      .values({
        userId,
        type: WalletAccountType.POINTS,
        currency: 'PTS',
      })
      .orIgnore()
      .execute();
    await manager.findOneOrFail(WalletAccount, {
      where: { userId, type: WalletAccountType.POINTS },
      lock: { mode: 'pessimistic_write' },
    });
  }
  for (const booking of refundable) {
    // Existing helper throws if the debit is missing; false means already refunded.
    await refund(booking, manager);
    booking.paymentStatus = BookingPaymentStatus.CANCELLED;
    booking.paidAt = null;
  }
}
