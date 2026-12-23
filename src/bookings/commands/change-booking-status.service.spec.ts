import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ChangeBookingStatusService } from './change-booking-status.service';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { BookingsService } from '../bookings.service';
import { BookingsModule } from '../bookings.module';
import { BookingDecisionRepository } from '../repositories/booking-decision.repository';
import { TypeOrmBookingDecisionRepository } from '../repositories/typeorm-booking-decision.repository';

function fixture() {
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.PENDING,
    numberOfSeats: 2,
    grossPaymentAmount: 7000,
    paymentAmount: 7000,
    paymentStatus: BookingPaymentStatus.PENDING,
  } as Booking;
  const trip = {
    id: 'trip',
    driverId: 'driver',
    status: TripStatus.ACTIVE,
    totalSeats: 4,
    availableSeats: 4,
    pricePerSeat: 3500,
  } as Trip;
  const tx = {
    booking,
    trip,
    hasApprovedPassengerKyc: jest.fn().mockResolvedValue(false),
    acceptedSeatCount: jest.fn().mockResolvedValue(0),
    hasCompletedRide: jest.fn().mockResolvedValue(false),
    hasOtherSubsidyReservation: jest.fn().mockResolvedValue(false),
    saveBooking: jest.fn(async () => booking),
    saveTrip: jest.fn(),
    setAvailableSeats: jest.fn(),
    enqueueResponse: jest.fn(),
  };
  const repository = {
    withLockedBooking: jest.fn(async (_id, work) => work(tx)),
  };
  const config = { get: jest.fn() };
  const service = new ChangeBookingStatusService(repository, config as any);
  const decide = (
    status = BookingStatus.ACCEPTED,
    extra = {},
    invitationOnly = false,
    driverId = 'driver',
  ) =>
    service.execute('booking', driverId, { status, ...extra }, invitationOnly);
  return { booking, trip, tx, repository, config, service, decide };
}

describe('booking decision commands', () => {
  it('resolves the real module binding without database or network I/O', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BookingsModule,
    );
    const binding = providers.find(
      (p) => p.provide === BookingDecisionRepository,
    );
    expect(binding).toEqual({
      provide: BookingDecisionRepository,
      useClass: TypeOrmBookingDecisionRepository,
    });
    expect(providers).toContain(ChangeBookingStatusService);
    const module = await Test.createTestingModule({
      providers: [
        ChangeBookingStatusService,
        binding,
        { provide: getRepositoryToken(Booking), useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    }).compile();
    try {
      expect(module.get(ChangeBookingStatusService)).toBeInstanceOf(
        ChangeBookingStatusService,
      );
      expect(module.get(BookingDecisionRepository)).toBeInstanceOf(
        TypeOrmBookingDecisionRepository,
      );
    } finally {
      await module.close();
    }
  });

  it.each([
    ['', 'driver'],
    ['booking', ''],
  ])('rejects missing identity before SQL', async (id, driver) => {
    const f = fixture();
    await expect(
      f.service.execute(id, driver, { status: BookingStatus.ACCEPTED }),
    ).rejects.toThrow(NotFoundException);
    expect(f.repository.withLockedBooking).not.toHaveBeenCalled();
  });
  it('checks ownership even for an idempotent reply', async () => {
    const f = fixture();
    f.booking.status = BookingStatus.ACCEPTED;
    await expect(
      f.decide(BookingStatus.ACCEPTED, {}, false, 'other-driver'),
    ).rejects.toThrow('Seul le conducteur');
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
    expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
  });
  it('accepts once, reserves exactly the seats and enqueues once', async () => {
    const f = fixture();
    await f.decide();
    await f.decide();
    expect(f.booking.status).toBe(BookingStatus.ACCEPTED);
    expect(f.booking.acceptedAt).toBeInstanceOf(Date);
    expect(f.trip.availableSeats).toBe(2);
    expect(f.tx.acceptedSeatCount).toHaveBeenCalledWith(true);
    expect(f.tx.saveBooking).toHaveBeenCalledTimes(1);
    expect(f.tx.enqueueResponse).toHaveBeenCalledTimes(1);
    expect(f.tx.enqueueResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        eventKey: 'booking-response:booking:accepted',
        userId: 'passenger',
      }),
    );
    expect(f.tx.hasApprovedPassengerKyc).not.toHaveBeenCalled();
  });
  it('does not overwrite a response from another device with a late native refusal', async () => {
    const f = fixture();
    f.booking.status = BookingStatus.ACCEPTED;
    await expect(
      f.decide(BookingStatus.REJECTED, { rejectionReason: 'Test' }, true),
    ).rejects.toThrow('déjà été traitée');
    expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
  });
  it.each([
    BookingStatus.CANCELLED,
    BookingStatus.REJECTED,
    BookingStatus.EXPIRED,
    BookingStatus.NO_SHOW,
    BookingStatus.BOARDING_UNCERTAIN,
  ])('does not reopen %s', async (status) => {
    const f = fixture();
    f.booking.status = status;
    await expect(f.decide()).rejects.toThrow('Impossible de modifier');
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
    expect(f.tx.saveTrip).not.toHaveBeenCalled();
  });
  it.each([TripStatus.CANCELLED, TripStatus.COMPLETED])(
    'does not accept on a %s trip',
    async (status) => {
      const f = fixture();
      f.trip.status = status;
      await expect(f.decide()).rejects.toThrow(
        "Ce trajet n'est plus disponible",
      );
      expect(f.tx.saveBooking).not.toHaveBeenCalled();
    },
  );
  it('requires approved KYC when the trip requires it', async () => {
    const f = fixture();
    f.trip.requiresPassengerKyc = true;
    await expect(f.decide()).rejects.toMatchObject({
      response: {
        code: 'PASSENGER_KYC_REQUIRED',
        tripId: 'trip',
        bookingId: 'booking',
      },
    });
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
    f.tx.hasApprovedPassengerKyc.mockResolvedValue(true);
    await f.decide();
    expect(f.booking.status).toBe(BookingStatus.ACCEPTED);
  });
  it('checks capacity before altering an explicitly agreed fare', async () => {
    const f = fixture();
    f.booking.proposedPricePerSeat = 2500;
    f.tx.acceptedSeatCount.mockResolvedValue(3);
    await expect(
      f.decide(BookingStatus.ACCEPTED, { acceptedPricePerSeat: 2500 }),
    ).rejects.toThrow('Pas assez');
    expect(f.booking.grossPaymentAmount).toBe(7000);
    expect(f.trip.availableSeats).toBe(4);
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
  });
  it('keeps price consent mandatory through native actions', async () => {
    const f = fixture();
    f.booking.proposedPricePerSeat = 2500;
    await expect(
      f.decide(BookingStatus.ACCEPTED, {}, true),
    ).rejects.toMatchObject({
      response: { code: 'BOOKING_PRICE_CONFIRMATION_REQUIRED' },
    });
    expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
  });
  it('uses the transaction history and the existing subsidy policy when repricing', async () => {
    const f = fixture();
    f.booking.proposedPricePerSeat = 2500;
    f.config.get.mockImplementation((key) =>
      key === 'FIRST_TRIP_SUBSIDY_ENABLED' ? 'true' : undefined,
    );
    await f.decide(BookingStatus.ACCEPTED, { acceptedPricePerSeat: 2500 });
    expect(f.tx.hasCompletedRide).toHaveBeenCalledTimes(1);
    expect(f.tx.hasOtherSubsidyReservation).toHaveBeenCalledTimes(1);
    expect(f.booking).toMatchObject({
      grossPaymentAmount: 5000,
      paymentAmount: 2000,
      zwangaSubsidyAmount: 3000,
    });
    expect(f.trip.pricePerSeat).toBe(3500);
  });
  it('refuses without accepting the proposal, releases the subsidy and recomputes seats', async () => {
    const f = fixture();
    Object.assign(f.booking, {
      status: BookingStatus.ACCEPTED,
      firstTripSubsidyApplied: true,
      paymentAmount: 2800,
      zwangaSubsidyAmount: 4200,
    });
    f.trip.availableSeats = 2;
    f.tx.acceptedSeatCount.mockResolvedValue(1);
    await f.decide(BookingStatus.REJECTED, {
      rejectionReason: '  Indisponible  ',
    });
    expect(f.booking).toMatchObject({
      status: BookingStatus.REJECTED,
      rejectionReason: 'Indisponible',
      paymentAmount: 7000,
      zwangaSubsidyAmount: 0,
      firstTripSubsidyApplied: false,
    });
    expect(f.tx.setAvailableSeats).toHaveBeenCalledWith(3);
  });
  it('requires a refusal reason', async () => {
    const f = fixture();
    await expect(
      f.decide(BookingStatus.REJECTED, { rejectionReason: ' ' }),
    ).rejects.toThrow('motif de refus');
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
  });
  it.each([BookingStatus.REJECTED, BookingStatus.CANCELLED])(
    'keeps request-origin %s restrictions',
    async (status) => {
      const f = fixture();
      f.trip.tripRequestId = 'request';
      await expect(
        f.decide(status, { rejectionReason: 'Test' }),
      ).rejects.toThrow('commande de trajet');
      expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
      expect(f.tx.saveBooking).not.toHaveBeenCalled();
    },
  );
  it('does not duplicate request-origin acceptance notifications', async () => {
    const f = fixture();
    f.trip.tripRequestId = 'request';
    await f.decide();
    expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
  });
  it('keeps the completion transition and pickup prerequisite unchanged', async () => {
    const f = fixture();
    f.booking.status = BookingStatus.ACCEPTED;
    await expect(f.decide(BookingStatus.COMPLETED)).rejects.toThrow(
      'prise en charge',
    );
    f.booking.pickedUpAt = new Date();
    await f.decide(BookingStatus.COMPLETED);
    expect(f.booking).toMatchObject({
      status: BookingStatus.COMPLETED,
      pickedUp: true,
      droppedOff: true,
      droppedOffConfirmedByPassenger: true,
    });
    expect(f.tx.enqueueResponse).not.toHaveBeenCalled();
  });
  it('aborts before changing the decision when the outbox write fails', async () => {
    const f = fixture();
    f.tx.enqueueResponse.mockRejectedValue(new Error('outbox failed'));
    await expect(f.decide()).rejects.toThrow('outbox failed');
    expect(f.booking.status).toBe(BookingStatus.PENDING);
    expect(f.tx.saveBooking).not.toHaveBeenCalled();
  });
});

describe('booking decision facade post-commit effects', () => {
  it.each([
    BookingStatus.ACCEPTED,
    BookingStatus.REJECTED,
    BookingStatus.CANCELLED,
    BookingStatus.COMPLETED,
  ])(
    'waits for commit before %s effects and propagates transaction failure',
    async (status) => {
      const booking = { id: 'booking', status } as Booking;
      let commit!: (b: Booking) => void;
      const pending = new Promise<Booking>((resolve) => {
        commit = resolve;
      });
      const decisions = { execute: jest.fn().mockReturnValue(pending) };
      const service = Object.assign(Object.create(BookingsService.prototype), {
        decisions,
        logger: { log() {} },
        refundPointsPaymentIfNeeded: jest.fn(),
        settlePaymentAfterArrival: jest.fn(),
        invalidateBookingCaches: jest.fn(),
        cacheService: { del: jest.fn() },
      });
      const work = service.updateStatus('booking', 'driver', { status });
      await Promise.resolve();
      for (const method of [
        'refundPointsPaymentIfNeeded',
        'settlePaymentAfterArrival',
        'invalidateBookingCaches',
      ])
        expect(service[method]).not.toHaveBeenCalled();
      commit(booking);
      expect(await work).toBe(booking);
      expect(service.refundPointsPaymentIfNeeded).toHaveBeenCalledTimes(
        [BookingStatus.REJECTED, BookingStatus.CANCELLED].includes(status)
          ? 1
          : 0,
      );
      expect(service.settlePaymentAfterArrival).toHaveBeenCalledTimes(
        status === BookingStatus.COMPLETED ? 1 : 0,
      );
      expect(service.invalidateBookingCaches).toHaveBeenCalledWith(booking);
      expect(service.cacheService.del).toHaveBeenCalledTimes(status === BookingStatus.ACCEPTED ? 1 : 0);
      for (const method of [
        'refundPointsPaymentIfNeeded',
        'settlePaymentAfterArrival',
        'invalidateBookingCaches',
      ])
        service[method].mockClear();
      decisions.execute.mockRejectedValue(new Error('commit failed'));
      await expect(
        service.updateStatus('booking', 'driver', { status }),
      ).rejects.toThrow('commit failed');
      for (const method of [
        'refundPointsPaymentIfNeeded',
        'settlePaymentAfterArrival',
        'invalidateBookingCaches',
      ])
        expect(service[method]).not.toHaveBeenCalled();
    },
  );
});
