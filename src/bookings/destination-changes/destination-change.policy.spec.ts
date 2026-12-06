import { calculateDestinationChangeFare, formatDestinationChangeAmount } from './destination-change.policy';

const base = {
  currentGrossAmount: 10000,
  currentPassengerAmount: 10000,
  numberOfSeats: 1,
  travelledRouteMeters: 4000,
  oldRemainingRouteMeters: 6000,
  newRemainingRouteMeters: 6000,
  firstTripSubsidyApplied: false,
  passengerPaymentRate: null,
};

describe('destination change fare', () => {
  it('keeps the price when the new remaining route has the same length', () => {
    expect(calculateDestinationChangeFare(base)).toMatchObject({
      grossAmount: 10000,
      passengerAmount: 10000,
      adjustmentAmount: 0,
      pricePerKilometer: 1000,
    });
  });
  it('prices travelled + new remaining distance at the agreed km rate', () => {
    expect(
      calculateDestinationChangeFare({ ...base, newRemainingRouteMeters: 11000 }),
    ).toMatchObject({
      grossAmount: 15000,
      passengerAmount: 15000,
      adjustmentAmount: 5000,
      newRouteMeters: 15000,
      originalRouteMeters: 10000,
    });
  });
  it('lowers the price for a closer destination, down to the minimum', () => {
    expect(
      calculateDestinationChangeFare({ ...base, newRemainingRouteMeters: 1000 }).grossAmount,
    ).toBe(5000);
    expect(
      calculateDestinationChangeFare({ ...base, travelledRouteMeters: 500, oldRemainingRouteMeters: 9500, newRemainingRouteMeters: 500 }).grossAmount,
    ).toBe(2500);
  });
  it('applies the minimum per seat but never above the agreed fare', () => {
    expect(
      calculateDestinationChangeFare({ ...base, numberOfSeats: 2, newRemainingRouteMeters: 0, travelledRouteMeters: 1000, oldRemainingRouteMeters: 9000 }).grossAmount,
    ).toBe(5000);
    expect(
      calculateDestinationChangeFare({ ...base, currentGrossAmount: 2000, currentPassengerAmount: 2000, newRemainingRouteMeters: 1000 }).grossAmount,
    ).toBe(2000);
  });
  it('keeps a free ride free', () => {
    expect(
      calculateDestinationChangeFare({ ...base, currentGrossAmount: 0, currentPassengerAmount: 0, newRemainingRouteMeters: 20000 }),
    ).toMatchObject({ grossAmount: 0, passengerAmount: 0, subsidyAmount: 0 });
  });
  it('keeps the subsidy share and its 7 500 FC ceiling', () => {
    expect(
      calculateDestinationChangeFare({ ...base, currentPassengerAmount: 4000, firstTripSubsidyApplied: true, passengerPaymentRate: 0.4, newRemainingRouteMeters: 11000 }),
    ).toMatchObject({ grossAmount: 15000, passengerAmount: 7500, subsidyAmount: 7500 });
    expect(
      calculateDestinationChangeFare({ ...base, currentPassengerAmount: 4000, firstTripSubsidyApplied: true, passengerPaymentRate: 0.4, newRemainingRouteMeters: 26000 }),
    ).toMatchObject({ grossAmount: 30000, passengerAmount: 22500, subsidyAmount: 7500 });
  });
  it.each([
    { currentGrossAmount: NaN },
    { currentPassengerAmount: 20000 },
    { numberOfSeats: 0 },
    { travelledRouteMeters: -1 },
    { travelledRouteMeters: 0, oldRemainingRouteMeters: 0 },
    { newRemainingRouteMeters: 1e12 },
    { firstTripSubsidyApplied: true, passengerPaymentRate: null },
  ])('rejects invalid inputs %o', (override) => {
    expect(() => calculateDestinationChangeFare({ ...base, ...override })).toThrow();
  });
});

describe('destination change amounts in notifications', () => {
  it('shows whole francs with French grouping, also for decimal columns', () => {
    expect(formatDestinationChangeAmount('4937.00').replace(/\s/g, ' ')).toBe('4 937');
    expect(formatDestinationChangeAmount(14169)).toMatch(/^14\s169$/);
    expect(formatDestinationChangeAmount(500)).toBe('500');
  });
});
