import { NotificationService } from './notifications.service';

describe('delayed passenger cancellation delivery', () => {
  it.each([true, false])('uses current request/booking/driver state before delivery (%s)', async relevant => {
    const query = jest.fn().mockResolvedValue(relevant ? [{}] : []);
    const service: any = Object.assign(Object.create(NotificationService.prototype), { notificationRepository: { manager: { query } } });
    expect(await service.isCriticalNotificationStillDeliverable({ userId: 'driver',
      data: { type: 'passenger_trip_interruption_cancelled', bookingId: 'booking', tripId: 'trip', requestId: 'stop' } })).toBe(relevant);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('passenger_trip_interruption_requests'), ['stop', 'booking', 'trip', 'driver']);
  });
  it('rejects an incomplete cancellation notification without querying or sending', async () => {
    const query = jest.fn();
    const service: any = Object.assign(Object.create(NotificationService.prototype), { notificationRepository: { manager: { query } } });
    expect(await service.isCriticalNotificationStillDeliverable({ data: { type: 'passenger_trip_interruption_cancelled' } })).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
