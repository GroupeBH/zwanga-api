import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import * as detection from '../boarding-detection';
import { AutomaticBoardingService } from './automatic-boarding.service';
import { AutomaticBoardingAbsenceService } from './automatic-boarding-absence.service';

function fixture() {
  const now = new Date();
  const point = { type: 'Point' as const, coordinates: [15, -4] };
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
    pickedUp: false,
    pickedUpConfirmedByPassenger: false,
    paymentMode: TripPaymentMode.ELECTRONIC,
    paymentStatus: BookingPaymentStatus.PENDING,
    paymentAmount: 4000,
    grossPaymentAmount: 10000,
    firstTripSubsidyApplied: true,
    zwangaSubsidyAmount: 6000,
    passengerPaymentRate: 0.4,
    driverPickupArrivedAt: new Date(now.getTime() - 11 * 60_000),
    passengerOriginPoint: point,
    passengerCurrentLocation: point,
    passengerLastLocationUpdateAt: now,
    trip: {
      id: 'trip',
      driverId: 'driver',
      status: TripStatus.ACTIVE,
      currentLocation: { type: 'Point', coordinates: [15, -4 + 200 / 111195] },
      lastLocationUpdateAt: now,
      departurePoint: point,
    },
  } as Booking;
  const repository = {
    hasApprovedPassengerKyc: jest.fn().mockResolvedValue(true),
    markDriverArrived: jest.fn().mockResolvedValue(undefined),
    confirmPickup: jest.fn().mockResolvedValue(true),
    markAbsence: jest.fn().mockResolvedValue(true),
  };
  const history = {
    getDriverLocationHistory: jest.fn().mockResolvedValue(null),
    getPassengerLocationHistory: jest.fn().mockResolvedValue(null),
    getBoardingCandidate: jest.fn().mockResolvedValue(null),
    saveBoardingCandidate: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    get: jest.fn().mockReturnValue(undefined),
  } as unknown as ConfigService;
  const boarding = new AutomaticBoardingService(
    repository,
    history as any,
    config,
  );
  const absence = new AutomaticBoardingAbsenceService(
    repository,
    boarding,
    config,
  );
  const after = jest.fn().mockResolvedValue(undefined);
  return { now, booking, repository, history, boarding, absence, after };
}

describe('automatic boarding decisions', () => {
  afterEach(() => jest.restoreAllMocks());
  const confirmed = () =>
    jest.spyOn(detection, 'evaluateBoardingDetection').mockReturnValue({
      decision: 'CONFIRM',
      candidate: null,
      metrics: { confidenceScore: 95 },
    } as any);

  it('stops before history and writes when KYC is required but not approved', async () => {
    const h = fixture();
    h.booking.trip.requiresPassengerKyc = true;
    h.repository.hasApprovedPassengerKyc.mockResolvedValue(false);
    expect(
      await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after),
    ).toBeNull();
    expect(h.history.getDriverLocationHistory).not.toHaveBeenCalled();
    expect(h.repository.confirmPickup).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });

  it('persists observation without confirming or notifying when evidence is insufficient', async () => {
    const h = fixture();
    const candidate = {
      state: detection.BoardingDetectionState.BOARDING_CANDIDATE,
    };
    jest
      .spyOn(detection, 'evaluateBoardingDetection')
      .mockReturnValue({ decision: 'OBSERVE', candidate, metrics: {} } as any);
    expect(
      await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after),
    ).toBeNull();
    expect(h.history.saveBoardingCandidate).toHaveBeenCalledWith(
      'trip',
      'driver',
      'passenger',
      candidate,
    );
    expect(h.repository.confirmPickup).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });

  it('only runs effects after the winning conditional pickup write and preserves a successful payment', async () => {
    confirmed();
    const h = fixture();
    h.booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
    h.booking.paymentReference = 'paid-reference';
    let resolve!: (value: boolean) => void;
    h.repository.confirmPickup.mockImplementation(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
    );
    const running = h.boarding.tryConfirmAutomaticPickup(h.booking, h.after);
    // History and candidate loads precede the SQL write.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(h.after).not.toHaveBeenCalled();
    expect(h.booking.pickedUp).toBe(false);
    resolve(true);
    expect(await running).toMatchObject({
      type: 'pickup_confirmed',
      confidenceScore: 95,
    });
    const patch = h.repository.confirmPickup.mock.calls[0][1];
    expect(patch).not.toHaveProperty('paymentStatus');
    expect(patch).not.toHaveProperty('paymentReference');
    expect(h.booking.paymentReference).toBe('paid-reference');
    expect(h.after).toHaveBeenCalledWith(
      h.booking,
      expect.objectContaining({
        recoveredFromNoShow: false,
        wasPickedUp: false,
        wasConfirmedByPassenger: false,
      }),
    );
  });

  it('returns no event and runs no effects when a manual confirmation wins', async () => {
    confirmed();
    const h = fixture();
    h.repository.confirmPickup.mockResolvedValue(false);
    expect(
      await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after),
    ).toBeNull();
    expect(h.booking.pickedUp).toBe(false);
    expect(h.after).not.toHaveBeenCalled();
  });

  it.each(['alreadyBoarded', 'guest', 'stale'] as const)('avoids obsolete GPS work for %s', async reason => {
    const h = fixture();
    if (reason === 'alreadyBoarded') h.booking.pickedUp = true;
    if (reason === 'guest') h.booking.isGuestRide = true;
    if (reason === 'stale') h.booking.passengerLastLocationUpdateAt = new Date(0);
    expect(await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after)).toBeNull();
    expect(h.history.getDriverLocationHistory).not.toHaveBeenCalled();
    expect(h.repository.confirmPickup).not.toHaveBeenCalled();
  });

  it('keeps an initiated payment intact on automatic pickup', async () => {
    confirmed();
    const h = fixture();
    h.booking.paymentStatus = BookingPaymentStatus.INITIATED;
    h.booking.paymentReference = 'ongoing-payment';
    await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after);
    expect(h.repository.confirmPickup.mock.calls[0][1]).not.toHaveProperty('paymentStatus');
    expect(h.booking.paymentReference).toBe('ongoing-payment');
  });

  it('keeps late recovery distinct from a fresh pickup', async () => {
    confirmed();
    const h = fixture();
    h.booking.status = BookingStatus.NO_SHOW;
    expect(
      await h.boarding.tryConfirmAutomaticPickup(h.booking, h.after),
    ).toMatchObject({
      detectionMethod: 'automatic_shared_movement_late_recovery',
    });
    expect(h.after).toHaveBeenCalledWith(
      h.booking,
      expect.objectContaining({ recoveredFromNoShow: true }),
    );
    expect(h.booking.status).toBe(BookingStatus.ACCEPTED);
  });

  it('does not run notifications or mutate boarding on an SQL failure', async () => {
    confirmed();
    const h = fixture();
    h.repository.confirmPickup.mockRejectedValue(new Error('SQL failed'));
    await expect(
      h.boarding.tryConfirmAutomaticPickup(h.booking, h.after),
    ).rejects.toThrow('SQL failed');
    expect(h.booking.pickedUp).toBe(false);
    expect(h.after).not.toHaveBeenCalled();
  });
});

describe('automatic absence decisions', () => {
  it.each([false, true])(
    'keeps subsidy and successful-payment rules for no-show (prepaid=%s)',
    async (prepaid) => {
      const h = fixture();
      if (prepaid) h.booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
      expect(
        await h.absence.tryConfirmAutomaticNoShow(h.booking, h.after),
      ).toMatchObject({ type: 'passenger_no_show' });
      expect(h.repository.markAbsence).toHaveBeenCalledWith(
        'booking',
        h.now,
        expect.objectContaining({ status: BookingStatus.NO_SHOW }),
      );
      if (prepaid) {
        expect(h.repository.markAbsence.mock.calls[0][2]).not.toHaveProperty(
          'paymentStatus',
        );
        expect(h.booking.zwangaSubsidyAmount).toBe(6000);
      } else {
        expect(h.booking).toMatchObject({
          paymentStatus: BookingPaymentStatus.CANCELLED,
          paymentAmount: 10000,
          firstTripSubsidyApplied: false,
          zwangaSubsidyAmount: 0,
        });
      }
      expect(h.after).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['early', 'stalePassenger', 'staleDriver', 'boarded'] as const)(
    'does not declare absence for %s',
    async (kind) => {
      const h = fixture();
      if (kind === 'early') h.booking.driverPickupArrivedAt = h.now;
      if (kind === 'stalePassenger')
        h.booking.passengerLastLocationUpdateAt = new Date(0);
      if (kind === 'staleDriver')
        h.booking.trip.lastLocationUpdateAt = new Date(0);
      if (kind === 'boarded') h.booking.pickedUp = true;
      expect(
        await h.absence.tryConfirmAutomaticNoShow(h.booking, h.after),
      ).toBeNull();
      expect(h.repository.markAbsence).not.toHaveBeenCalled();
      expect(h.after).not.toHaveBeenCalled();
    },
  );

  it('does not mark uncertain while a fresh boarding candidate can still complete', async () => {
    const h = fixture();
    h.history.getBoardingCandidate.mockResolvedValue({
      state: detection.BoardingDetectionState.BOARDING_CANDIDATE,
      createdAt: h.now.toISOString(),
    });
    expect(
      await h.absence.markAutomaticBoardingUncertain(
        h.booking,
        h.booking.trip,
        h.now,
        h.after,
      ),
    ).toBeNull();
    expect(h.repository.markAbsence).not.toHaveBeenCalled();
    expect(h.after).not.toHaveBeenCalled();
  });

  it.each(['noShow', 'uncertain'])(
    'does not mutate payment or notify when %s loses its write',
    async (kind) => {
      const h = fixture();
      h.repository.markAbsence.mockResolvedValue(false);
      const before = { ...h.booking };
      const result =
        kind === 'noShow'
          ? await h.absence.tryConfirmAutomaticNoShow(h.booking, h.after)
          : await h.absence.markAutomaticBoardingUncertain(
              h.booking,
              h.booking.trip,
              h.now,
              h.after,
            );
      expect(result).toBeNull();
      expect(h.booking).toEqual(before);
      expect(h.after).not.toHaveBeenCalled();
    },
  );
});
