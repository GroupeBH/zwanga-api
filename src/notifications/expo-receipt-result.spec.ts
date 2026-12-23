import {
  Notification,
  NotificationStatus,
} from './entities/notification.entity';
import { saveExpoReceiptResult } from './expo-receipt-result';
import type { Repository } from 'typeorm';

describe('Expo receipt completion fencing', () => {
  const claimed = Object.assign(new Notification(), {
    id: 'notice',
    messageId: 'expo-ticket:ticket',
    errorMessage: 'EXPO_RECEIPT_CHECKING:claim-a',
    status: NotificationStatus.SENT,
    isActive: true,
    isRead: false,
    data: { type: 'driver_dispatch_offer' },
    pushAttempts: 0,
  } satisfies Partial<Notification>);
  const fixture = (affected = 1) => {
    const update = jest.fn().mockResolvedValue({ affected });
    return {
      update,
      repository: { update } as unknown as Repository<Notification>,
    };
  };
  it.each(['confirmed', 'unavailable', 'failed'] as const)(
    'only writes transport fields on %s and fences against the claimed ticket',
    async (status) => {
      const f = fixture();
      const outcome =
        status === 'confirmed'
          ? { status, receiptId: 'ticket' }
          : status === 'failed'
            ? { status, message: 'Invalid device', invalidToken: true }
            : { status };
      const before = structuredClone(claimed);
      expect(await saveExpoReceiptResult(f.repository, claimed, outcome)).toBe(
        true,
      );
      const [where, patch] = f.update.mock.calls[0] as [
        object,
        Record<string, unknown>,
      ];
      expect(where).toEqual({
        id: 'notice',
        status: NotificationStatus.SENT,
        messageId: 'expo-ticket:ticket',
        errorMessage: 'EXPO_RECEIPT_CHECKING:claim-a',
      });
      for (const field of [
        'isActive',
        'isRead',
        'readAt',
        'data',
        'fcmToken',
        'title',
        'body',
      ])
        expect(patch).not.toHaveProperty(field);
      expect(claimed).toEqual(before);
      if (status === 'failed')
        expect(patch).toMatchObject({
          status: NotificationStatus.FAILED,
          pushPermanentFailure: true,
          pushAttempts: 1,
        });
    },
  );
  it('does not claim success if another receipt worker or sender replaced the ticket', async () => {
    const f = fixture(0);
    expect(
      await saveExpoReceiptResult(f.repository, claimed, {
        status: 'unavailable',
      }),
    ).toBe(false);
  });
  it('requires an owned receipt lease', async () => {
    const f = fixture();
    expect(
      await saveExpoReceiptResult(
        f.repository,
        { ...claimed, errorMessage: null },
        { status: 'unavailable' },
      ),
    ).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
  });
});
