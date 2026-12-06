import { Booking, BookingPaymentStatus, BookingStatus } from '../entities/booking.entity';
import { calculateInterruptionFare } from '../interruption-fare';
import { calculateDestinationChangeFare } from '../destination-changes/destination-change.policy';
import {
  addWaitFeeToFare,
  calculateWaitFee,
  formatWaitAmount,
  pickupWaitEnd,
  pickupWaitStart,
  waitBillingEnd,
  waitFeeBlockReason,
  waitFreeUntil,
} from './waiting.policy';

const at = (minutes: number, seconds = 0) => new Date(Date.UTC(2026, 11, 5, 10, minutes, seconds));
const booking = (overrides: Partial<Booking> = {}) => ({
  status: BookingStatus.ACCEPTED, pickedUp: true, paymentStatus: BookingPaymentStatus.PENDING,
  paymentAmount: 10000, grossPaymentAmount: 10000, zwangaSubsidyAmount: 0, waitingFeeAmount: 0,
  firstTripSubsidyApplied: false, passengerPaymentRate: null, ...overrides,
}) as Booking;

describe('waiting fee', () => {
  it('keeps the first five minutes free, then bills each complete minute at 100 FC', () => {
    expect(calculateWaitFee(at(0), at(5, 59))).toEqual({ elapsedSeconds: 359, billableMinutes: 0, feeAmount: 0 });
    expect(calculateWaitFee(at(0), at(6))).toMatchObject({ billableMinutes: 1, feeAmount: 100 });
    expect(calculateWaitFee(at(0), at(12, 30))).toMatchObject({ billableMinutes: 7, feeAmount: 700 });
  });
  it('never bills a negative duration and stops at the one-hour ceiling', () => {
    expect(calculateWaitFee(at(10), at(0))).toMatchObject({ billableMinutes: 0, feeAmount: 0 });
    expect(calculateWaitFee(at(0), new Date(at(0).getTime() + 5 * 3600_000))).toMatchObject({ billableMinutes: 55, feeAmount: 5500 });
    expect(waitFreeUntil(at(0))).toEqual(at(5));
    expect(waitBillingEnd(at(0))).toEqual(new Date(at(0).getTime() + 3600_000));
  });
  it('uses the terms recorded with the waiting period', () => {
    expect(calculateWaitFee(at(0), at(10), { freeMinutes: 2, ratePerMinute: 50, maxBillableMinutes: 5 })).toMatchObject({ billableMinutes: 5, feeAmount: 250 });
    expect(() => calculateWaitFee(at(0), new Date(NaN))).toThrow('Invalid waiting fee inputs');
  });
  it('formats amounts for people', () => {
    expect(formatWaitAmount('1500.00').replace(/\s/g, ' ')).toBe('1 500');
  });
});

describe('pickup wait window', () => {
  it('does not count the time before the agreed departure of a scheduled trip', () => {
    expect(pickupWaitStart(at(0), at(10))).toEqual(at(10));
    expect(pickupWaitStart(at(20), at(10))).toEqual(at(20));
    expect(pickupWaitStart(at(20), null)).toEqual(at(20));
  });
  it('ends at the earliest proof that the driver stopped waiting', () => {
    const base = { startedAt: at(0), validatedAt: at(12), vehicleAway: false };
    expect(pickupWaitEnd(base)).toEqual({ endedAt: at(12), departureUnknown: false });
    expect(pickupWaitEnd({ ...base, togetherSince: at(8) }).endedAt).toEqual(at(8));
    expect(pickupWaitEnd({ ...base, togetherSince: at(8), lastSeenAtPickup: at(7) }).endedAt).toEqual(at(7));
    expect(pickupWaitEnd({ ...base, lastSeenAtPickup: at(30), vehicleAway: true }).endedAt).toEqual(at(12));
    // A proof older than the start is not a negative wait.
    expect(pickupWaitEnd({ ...base, startedAt: at(10), togetherSince: at(8) }).endedAt).toEqual(at(10));
  });
  it('bills nothing when boarding is validated far away with no trace of the departure', () => {
    expect(pickupWaitEnd({ startedAt: at(0), validatedAt: at(40), vehicleAway: true })).toEqual({ endedAt: at(0), departureUnknown: true });
  });
});

describe('adding a waiting fee to a booking price', () => {
  it('is only possible on board, before the ride ends and before settlement starts', () => {
    expect(waitFeeBlockReason(booking(), 500)).toBeNull();
    expect(waitFeeBlockReason(booking({ status: BookingStatus.COMPLETED }), 500)).toBe('ride_finished');
    expect(waitFeeBlockReason(booking({ droppedOffAt: at(0) }), 500)).toBe('ride_finished');
    expect(waitFeeBlockReason(booking({ pickedUp: false }), 500)).toBe('not_boarded');
    for (const started of [
      { paymentStatus: BookingPaymentStatus.SUCCEEDED }, { paymentStatus: BookingPaymentStatus.INITIATED },
      { cashReceivedAt: at(0) }, { mixedPaymentAt: at(0) }, { tokenCashFallbackAt: at(0) }, { interruptionFareLocked: true },
      { paymentTransactionId: 'tx' }, { paymentReference: 'ref' }, { paidAt: at(0) },
    ]) expect(waitFeeBlockReason(booking(started), 500)).toBe('payment_started');
    expect(waitFeeBlockReason(booking({ paymentAmount: 0, grossPaymentAmount: 0 }), 500)).toBe('free_ride');
    expect(waitFeeBlockReason(booking({ paymentAmount: 99_999_900, grossPaymentAmount: 99_999_900 }), 500)).toBe('amount_limit');
  });
  it('raises the gross and passenger amounts together and leaves the subsidy untouched', () => {
    expect(addWaitFeeToFare(booking({ waitingFeeAmount: 200, paymentAmount: 10200, grossPaymentAmount: 10200 }), 300)).toEqual({
      grossAmount: 10500, passengerAmount: 10500, waitingFeeAmount: 500, passengerPaymentRate: null,
    });
    const subsidised = addWaitFeeToFare(booking({
      paymentAmount: 4000, grossPaymentAmount: 10000, zwangaSubsidyAmount: 6000, firstTripSubsidyApplied: true, passengerPaymentRate: 0.4,
    }), 500);
    expect(subsidised).toMatchObject({ grossAmount: 10500, passengerAmount: 4500, waitingFeeAmount: 500 });
    expect(subsidised.grossAmount - subsidised.passengerAmount).toBe(6000);
    expect(subsidised.passengerPaymentRate).toBeCloseTo(4500 / 10500, 10);
    // Legacy row without a stored gross amount: rebuild it from both shares.
    expect(addWaitFeeToFare(booking({ grossPaymentAmount: null, paymentAmount: 4000, zwangaSubsidyAmount: 6000 }), 100).grossAmount).toBe(10100);
  });
});

describe('waiting fees in later price recalculations', () => {
  it('are not prorated by an interruption', () => {
    expect(calculateInterruptionFare(10000, 10000, 10000, 5000)).toMatchObject({ finalAmount: 5000, passengerAmount: 5000 });
    expect(calculateInterruptionFare(10500, 10500, 10000, 5000, 500)).toMatchObject({
      originalAmount: 10500, originalPassengerAmount: 10500, finalAmount: 5500, passengerAmount: 5500, minimumAmount: 2000,
    });
    // Subsidised fare: the fee stays fully on the passenger share.
    expect(calculateInterruptionFare(10500, 4500, 10000, 5000, 500)).toMatchObject({ finalAmount: 5500, passengerAmount: 2500 });
    expect(() => calculateInterruptionFare(10500, 4500, 10000, 5000, 5000)).toThrow('Invalid interruption fare inputs');
  });
  it('are not scaled by a destination change', () => {
    const route = { numberOfSeats: 1, travelledRouteMeters: 4000, oldRemainingRouteMeters: 6000, newRemainingRouteMeters: 11000, firstTripSubsidyApplied: false, passengerPaymentRate: null };
    const plain = calculateDestinationChangeFare({ ...route, currentGrossAmount: 10000, currentPassengerAmount: 10000 });
    const withFee = calculateDestinationChangeFare({ ...route, currentGrossAmount: 10700, currentPassengerAmount: 10700, waitingFeeAmount: 700 });
    expect(plain).toMatchObject({ grossAmount: 15000, passengerAmount: 15000 });
    expect(withFee).toMatchObject({ currentGrossAmount: 10700, currentPassengerAmount: 10700, grossAmount: 15700, passengerAmount: 15700, pricePerKilometer: plain.pricePerKilometer });
  });
  it('keep the subsidy share of the route when the destination changes', () => {
    const fare = calculateDestinationChangeFare({
      numberOfSeats: 1, travelledRouteMeters: 5000, oldRemainingRouteMeters: 5000, newRemainingRouteMeters: 5000,
      currentGrossAmount: 10500, currentPassengerAmount: 4500, waitingFeeAmount: 500,
      firstTripSubsidyApplied: true, passengerPaymentRate: 4500 / 10500,
    });
    expect(fare).toMatchObject({ grossAmount: 10500, passengerAmount: 4500, subsidyAmount: 6000 });
    expect(() => calculateDestinationChangeFare({
      numberOfSeats: 1, travelledRouteMeters: 1, oldRemainingRouteMeters: 1, newRemainingRouteMeters: 1,
      currentGrossAmount: 1000, currentPassengerAmount: 1000, waitingFeeAmount: 2000, firstTripSubsidyApplied: false, passengerPaymentRate: null,
    })).toThrow();
  });
});
