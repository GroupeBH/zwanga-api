import { BadRequestException } from '@nestjs/common';
import { SafetyAlertType as Kind } from './entities/safety-alert.entity';
import { SafetyService } from './safety.service';

function fixture() {
  const manager = {
    query: jest.fn().mockResolvedValue([]),
    getRepository: () => ({ create: row => row, save: async row => ({ ...row, id: 'ticket' }) }),
    findOne: jest.fn().mockResolvedValue(null),
    create: jest.fn((_entity, row) => row),
    save: jest.fn((_entity, row) => ({ ...row, id: 'event' })),
  };
  const alerts = {
    manager: { transaction: (fn: Function) => fn(manager) },
    findOne: jest.fn().mockResolvedValue(null),
  };
  const contacts = { existsBy: jest.fn().mockResolvedValue(true) };
  const logger = { warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  const notify = jest.fn().mockRejectedValue(new Error('sensitive-provider-detail'));
  const service: SafetyService = Object.assign(Object.create(SafetyService.prototype), {
    safetyAlertRepository: alerts, emergencyContactRepository: contacts,
    config: { get: () => 'true' },
    userRepository: { findOne: jest.fn().mockResolvedValue({ fcmToken: 'synthetic' }) },
    notificationService: { sendNotification: notify }, logger, LOW_BATTERY_THRESHOLD: 15,
  });
  return { manager, service, contacts, notify, logger, alerts };
}

it.each([Kind.NO_RESPONSE, Kind.LOW_BATTERY, Kind.PHONE_SHUTDOWN])(
  'reserves %s for internal events', async type => {
    const f = fixture();
    await expect(f.service.createSafetyAlert('owner', { type })).rejects.toThrow(BadRequestException);
    expect(f.manager.save).not.toHaveBeenCalled();
  },
);

it('keeps the alert when the context is unavailable or the private receipt fails', async () => {
  const f = fixture();
  const result = await f.service.createSafetyAlert('owner', {
    type: Kind.EMERGENCY, tripId: 'stale', message: 'sensitive-message',
    latitude: 0, longitude: 0, batteryLevel: 0,
  });
  expect(result).toMatchObject({ userId: 'owner', contactDelivery: 'not_sent', tripId: null,
    bookingId: null, latitude: 0, longitude: 0, batteryLevel: 0, lastLocationUpdate: expect.any(Date) });
  expect(f.notify).toHaveBeenCalledWith('synthetic', expect.any(String), expect.any(String),
    { alertId: 'event', type: Kind.EMERGENCY }, 'owner');
  expect(f.logger.warn.mock.calls).toEqual([['SAFETY_OWNER_NOTIFICATION_FAILED']]);
  expect(f.logger.error).not.toHaveBeenCalled();
});

it('records an alert without loading contact details or implying delivery', async () => {
  const f = fixture();
  f.contacts.existsBy.mockResolvedValue(false);
  const alert = await f.service.createSafetyAlert('owner', { type: Kind.MANUAL_ALERT });
  expect(alert.contactDelivery).toBe('not_sent');
  expect(f.notify).not.toHaveBeenCalled();
});

it('binds reads and changes to the owner and handles the real low-battery path', async () => {
  const f = fixture();
  await expect(f.service.findOneSafetyAlert('id', 'owner')).rejects.toMatchObject({ status: 404 });
  expect(f.alerts.findOne).toHaveBeenCalledWith({ where: { id: 'id', userId: 'owner' } });
  await expect(f.service.updateSafetyAlertStatus('id', 'other', { status: 'resolved' }))
    .rejects.toMatchObject({ status: 404 });
  expect(f.alerts.findOne).toHaveBeenCalledWith({ where: { id: 'id', userId: 'other' } });
  await f.service.updateLocation('owner', { latitude: 0, longitude: 0, batteryLevel: 0 });
  expect(f.manager.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: Kind.LOW_BATTERY }));
});
