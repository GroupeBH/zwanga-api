import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from './entities/booking.entity';
import { Trip } from '../trips/entities/trip.entity';
import {
  applyBookingSubsidy,
  canReserveBookingSubsidy,
  subsidyEnabled,
  subsidyPassengerRate,
  tripPaymentCurrency,
} from './booking-subsidy.policy';

describe('shared booking subsidy eligibility and snapshots', () => {
  const booking = () =>
    ({
      passengerId: 'passenger',
      status: BookingStatus.PENDING,
      numberOfSeats: 1,
    }) as Booking;
  const eligibility = () => ({
    enabled: () => true,
    currency: () => 'CDF',
    hasCompletedRide: jest.fn().mockResolvedValue(false),
    hasOtherSubsidyReservation: jest.fn().mockResolvedValue(false),
  });
  it('queries prior rides before checking another subsidy, and does not grant either twice', async () => {
    const e = eligibility();
    e.hasCompletedRide.mockResolvedValue(true);
    expect(await canReserveBookingSubsidy(booking(), 2500, e)).toBe(false);
    expect(e.hasOtherSubsidyReservation).not.toHaveBeenCalled();
    e.hasCompletedRide.mockResolvedValue(false);
    e.hasOtherSubsidyReservation.mockResolvedValue(true);
    expect(await canReserveBookingSubsidy(booking(), 2500, e)).toBe(false);
    e.hasOtherSubsidyReservation.mockResolvedValue(false);
    expect(await canReserveBookingSubsidy(booking(), 2500, e)).toBe(true);
  });
  it.each(['disabled', 'currency', 'released', 'missing-passenger', 'zero'])(
    'skips SQL for %s eligibility',
    async (reason) => {
      const e = eligibility(),
        b = booking();
      if (reason === 'disabled') e.enabled = () => false;
      if (reason === 'currency') b.paymentCurrency = 'USD';
      if (reason === 'released') b.status = BookingStatus.CANCELLED;
      if (reason === 'missing-passenger') b.passengerId = '';
      expect(
        await canReserveBookingSubsidy(b, reason === 'zero' ? 0 : 2500, e),
      ).toBe(false);
      expect(e.hasCompletedRide).not.toHaveBeenCalled();
      expect(e.hasOtherSubsidyReservation).not.toHaveBeenCalled();
    },
  );
  it('preserves mixed and interruption-locked fares without rechecking eligibility', async () => {
    const canReserve = jest.fn();
    const context = { canReserve, passengerRate: () => 0.4 };
    for (const patch of [
      { mixedPaymentAt: new Date(), mixedTokenAmount: 1000 },
      { interruptionFareLocked: true },
    ]) {
      const b: Booking = Object.assign(
        booking(),
        { grossPaymentAmount: 5000, paymentAmount: 2000 },
        patch,
      );
      const before = { ...b };
      const result = await applyBookingSubsidy(b, {} as Trip, context);
      expect(b).toEqual(before);
      expect(result.passengerAmount).toBe(b.mixedPaymentAt ? 3000 : 2000);
    }
    expect(canReserve).not.toHaveBeenCalled();
  });
  it('does not retroactively subsidize an already paid booking', async () => {
    const b = Object.assign(booking(), {
      paymentStatus: BookingPaymentStatus.SUCCEEDED,
      paymentAmount: 2500,
      grossPaymentAmount: 2500,
    });
    const context = { canReserve: jest.fn(), passengerRate: () => 0.4 };
    expect(await applyBookingSubsidy(b, {} as Trip, context)).toMatchObject({
      passengerAmount: 2500,
      firstTripSubsidyApplied: false,
    });
    expect(context.canReserve).not.toHaveBeenCalled();
  });
  it.each([undefined, null, '', false, '0', 'false', 'off', 'no'])(
    'keeps subsidy disabled for %s',
    (raw) => {
      expect(subsidyEnabled(raw, jest.fn())).toBe(false);
    },
  );
  it.each([true, '1', 'true', 'yes', ' on '])(
    'retains existing enable flag compatibility for %s',
    (raw) => {
      expect(subsidyEnabled(raw, jest.fn())).toBe(true);
    },
  );
  it('keeps defaults and warns without disclosing invalid configuration values', () => {
    const warn = jest.fn();
    expect(subsidyEnabled('invalid-value-not-to-log', warn)).toBe(false);
    expect(subsidyPassengerRate('invalid-value-not-to-log', warn)).toBe(0.4);
    expect(subsidyPassengerRate(undefined, warn)).toBe(0.4);
    expect(subsidyPassengerRate('0.6', warn)).toBe(0.6);
    expect(tripPaymentCurrency(' cdf ')).toBe('CDF');
    expect(tripPaymentCurrency(undefined)).toBe('CDF');
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'invalid-value-not-to-log',
    );
  });
});
