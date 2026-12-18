import type { Repository } from 'typeorm';
import {
  Notification,
  NotificationStatus,
} from './entities/notification.entity';
import { recordPushFailure } from './push-retry-policy';

type ReceiptResult =
  | { status: 'unavailable' }
  | { status: 'confirmed'; receiptId: string }
  | { status: 'failed'; message: string; invalidToken: boolean };

/** Receipt delivery and business visibility are independent. A late worker must
 * neither reactivate an invitation nor overwrite a new ticket/claim/read state. */
export async function saveExpoReceiptResult(
  repository: Repository<Notification>,
  claimed: Notification,
  result: ReceiptResult,
): Promise<boolean> {
  if (
    !claimed.messageId?.startsWith('expo-ticket:') ||
    !claimed.errorMessage?.startsWith('EXPO_RECEIPT_CHECKING:')
  )
    return false;

  const patch: Partial<
    Pick<
      Notification,
      | 'errorMessage'
      | 'messageId'
      | 'status'
      | 'pushAttempts'
      | 'pushRetryAt'
      | 'pushPermanentFailure'
    >
  > = { errorMessage: null };
  if (result.status === 'confirmed') {
    patch.messageId = `expo-receipt-ok:${result.receiptId}`;
  } else if (result.status === 'failed') {
    const failure = { ...claimed };
    recordPushFailure(failure);
    Object.assign(patch, {
      status: NotificationStatus.FAILED,
      messageId: null,
      errorMessage: result.message,
      pushAttempts: failure.pushAttempts,
      pushRetryAt: failure.pushRetryAt,
      pushPermanentFailure: result.invalidToken,
    });
  }
  const saved = await repository.update(
    {
      id: claimed.id,
      status: NotificationStatus.SENT,
      messageId: claimed.messageId,
      errorMessage: claimed.errorMessage,
    },
    patch,
  );
  return saved.affected === 1;
}
