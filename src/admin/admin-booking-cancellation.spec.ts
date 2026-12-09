import { AdminService } from './admin.service';

describe('admin booking removal facade', () => {
  it('checks admin authority and delegates with the real actor, retaining the sanitized history', async () => {
    const service = Object.assign(Object.create(AdminService.prototype), {
      ensureAdmin: jest.fn(), logger: { warn: jest.fn() },
      bookingsService: { cancelAsAdmin: jest.fn(), cancel: jest.fn() },
      findBookingOrFail: jest.fn().mockResolvedValue({ id: 'booking', status: 'cancelled' }),
      sanitizeBooking: jest.fn(v => v),
    });
    expect(await service.cancelBooking('booking', 'admin')).toEqual({ id: 'booking', status: 'cancelled' });
    expect(service.ensureAdmin).toHaveBeenCalledWith('admin', expect.any(String));
    expect(service.bookingsService.cancelAsAdmin).toHaveBeenCalledWith('booking', 'admin');
    expect(service.bookingsService.cancel).not.toHaveBeenCalled();
    service.ensureAdmin.mockRejectedValue(new Error('forbidden'));
    await expect(service.cancelBooking('booking', 'outsider')).rejects.toThrow('forbidden');
    expect(service.bookingsService.cancelAsAdmin).toHaveBeenCalledTimes(1);
  });
});
