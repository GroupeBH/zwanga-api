import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { assertFreshRecoveryPosition, recoveryCanSearch } from './destination-recovery.policy';
import { DestinationRecoveryDto } from './destination-recovery.dto';

describe('destination recovery guards', () => {
  const coordinates = { latitude: -4.32, longitude: 15.3 };
  it.each([-11_000, 61_000, NaN])('rejects stale/future/invalid age %s', age => {
    expect(() => assertFreshRecoveryPosition(coordinates, Number.isNaN(age) ? '' : new Date(Date.now() - age).toISOString())).toThrow();
  });
  it('does not consider an unknown amount a free ride', () => {
    expect(recoveryCanSearch({ status: 'completed', droppedOff: true, paymentAmount: null }, 'driver_stop')).toBe(false);
  });
  it('recognizes driver-confirmed cash independently of the electronic provider status', () => {
    const b = { status: 'completed', droppedOff: true, paymentAmount: 2000, paymentStatus: 'not_required', paymentMode: 'cash' };
    expect(recoveryCanSearch(b, 'driver_stop')).toBe(false);
    const paid = { ...b, cashReceivedAt: new Date() };
    expect(recoveryCanSearch(paid, 'driver_stop')).toBe(true);
    expect(recoveryCanSearch({ ...paid, paymentMode: 'electronic' }, 'driver_stop')).toBe(false);
    expect(recoveryCanSearch({ ...paid, status: 'accepted' }, 'driver_stop')).toBe(false);
    expect(recoveryCanSearch({ ...paid, droppedOff: false }, 'driver_stop')).toBe(false);
  });
  it('normal stop waits for payment, self-declared exit preserves the debt without blocking search', () => {
    const b = { status: 'completed', droppedOffConfirmedByPassenger: true, paymentAmount: 2000, paymentStatus: 'pending' };
    expect(recoveryCanSearch(b, 'driver_stop')).toBe(false);
    expect(recoveryCanSearch(b, 'passenger_exit')).toBe(true);
    expect(recoveryCanSearch({ ...b, status: 'accepted' }, 'passenger_exit')).toBe(false);
    expect(recoveryCanSearch({ ...b, paymentStatus: 'succeeded' }, 'driver_stop')).toBe(true);
    expect(recoveryCanSearch({ ...b, paymentAmount: 0 }, 'driver_stop')).toBe(true);
  });
  it.each(['coordinates', 'safelyExited', 'observedAt', 'changeId'])('requires %s for a safe exit', async field => {
    const dto: any = { changeId: '00000000-0000-4000-8000-000000000001', mode: 'passenger_exit', coordinates,
      observedAt: new Date().toISOString(), safelyExited: true, confirmedPassengerAmount: 2000 };
    delete dto[field]; expect((await validate(plainToInstance(DestinationRecoveryDto, dto))).length).toBeGreaterThan(0);
  });
});
