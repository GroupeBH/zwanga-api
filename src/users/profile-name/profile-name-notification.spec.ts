import { NotificationService } from '../../notifications/notifications.service';
import { profileNameFingerprint } from './profile-name.policy';
import { getMessaging } from 'firebase-admin/messaging';
jest.mock('firebase-admin/messaging', () => ({ getMessaging: jest.fn() }));

describe('profile reminder delivery boundary', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-30T10:00:00Z'));
  });
  afterEach(() => jest.useRealTimers());
  function fixture() {
    const repository = {
      manager: {
        query: jest
          .fn()
          .mockResolvedValue([{ firstName: 'XZCXZCXZ', lastName: 'ZXCXZC' }]),
      },
    };
    const service: any = Object.assign(
      Object.create(NotificationService.prototype),
      {
        configService: { get: jest.fn().mockReturnValue(undefined) },
        notificationRepository: repository,
        suppressCriticalNotification: jest.fn().mockResolvedValue(undefined),
        userRepository: {
          query: jest.fn().mockResolvedValue([
            {
              id: 'user',
              fcmToken: 'fresh-token',
              hasExclusivePushToken: true,
            },
          ]),
        },
      },
    );
    const notification = {
      id: 'notice',
      userId: 'user',
      data: {
        type: 'profile_name_review',
        fingerprint: profileNameFingerprint('XZCXZCXZ', 'ZXCXZC'),
        expiresAt: '2026-12-01T10:00:00Z',
      },
    };
    return { repository, service, notification };
  }
  it('prepares a relevant reminder without consulting a feature flag', async () => {
    const f = fixture();
    expect(await f.service.prepareSavedNotification(f.notification)).toBe('fresh-token');
    expect(f.service.configService.get).not.toHaveBeenCalled();
    expect(f.service.suppressCriticalNotification).not.toHaveBeenCalled();
  });
  it('revalidates the profile before resolving the fresh device token', async () => {
    const f = fixture();
    expect(await f.service.prepareSavedNotification(f.notification)).toBe(
      'fresh-token',
    );
    f.repository.manager.query.mockResolvedValue([
      { firstName: 'Jean', lastName: 'Ng' },
    ]);
    expect(await f.service.prepareSavedNotification(f.notification)).toBeNull();
    expect(f.service.userRepository.query).toHaveBeenCalledTimes(1);
  });
  it('fails closed when the database cannot check current identity', async () => {
    const f = fixture();
    f.repository.manager.query.mockRejectedValue(
      new Error('synthetic SQL outage'),
    );
    await expect(
      f.service.prepareSavedNotification(f.notification),
    ).rejects.toThrow('synthetic SQL outage');
    expect(f.service.userRepository.query).not.toHaveBeenCalled();
  });

  it('uses the normal FCM channel with a bounded TTL, without ride ringing', async () => {
    const f = fixture();
    f.service.firebaseApp = {};
    const send = jest.fn().mockResolvedValue('synthetic-fcm-message');
    (getMessaging as jest.Mock).mockReturnValue({ send });
    await f.service.sendFirebaseNotification(f.notification, 'synthetic-token');
    expect(send.mock.calls[0][0]).toMatchObject({
      android: {
        priority: 'normal',
        ttl: 3600000,
        notification: { channelId: 'zwanga_default' },
      },
      apns: { headers: { 'apns-priority': '5' } },
    });
    expect(send.mock.calls[0][0].data).not.toHaveProperty('ringAlert');
    expect(send.mock.calls[0][0].android.notification).not.toHaveProperty(
      'sound',
    );
  });

  it('keeps Expo reminders out of the ride ringing and high priority channel', async () => {
    const f = fixture();
    const original = global.fetch;
    const send = jest
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => ({ data: { status: 'ok', id: 'synthetic-ticket' } }),
      });
    global.fetch = send;
    try {
      await f.service.sendExpoPushNotification(
        f.notification,
        'ExponentPushToken[synthetic]',
      );
      const push = JSON.parse(send.mock.calls[0][1].body);
      expect(push).toMatchObject({
        priority: 'normal',
        ttl: 3600,
        sound: 'default',
      });
      expect(push).not.toHaveProperty('categoryId');
      expect(push).not.toHaveProperty('interruptionLevel');
      expect(push.data).not.toHaveProperty('ringAlert');
    } finally {
      global.fetch = original;
    }
  });
});
