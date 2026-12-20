import { ConfigService } from '@nestjs/config';
import { BookingPaymentsService } from './booking-payments.service';
import {
  Booking,
  BookingStatus,
  BookingPaymentStatus,
} from '../entities/booking.entity';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../../payments/entities/payment-transaction.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import { TypeOrmBookingPaymentRepository } from '../repositories/typeorm-booking-payment.repository';

function fixture() {
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.COMPLETED,
    paymentStatus: BookingPaymentStatus.PENDING,
    paymentMode: TripPaymentMode.ELECTRONIC,
    paymentTransactionId: 'payment',
    paymentAmount: 4000,
    grossPaymentAmount: 4000,
  } as Booking;
  const payment = {
    id: 'payment',
    reference: 'reference',
    relatedEntityId: booking.id,
    relatedEntityType: 'booking',
    purpose: PaymentPurpose.TRIP_BOOKING,
    status: PaymentStatus.SUCCEEDED,
    amount: 4000,
    currency: 'CDF',
  } as PaymentTransaction;
  let inTransaction = false;
  const tx = {
    booking,
    flagPaymentConflict: jest.fn(),
    findTrip: jest.fn().mockResolvedValue({ id: 'trip', pricePerSeat: 4000 }),
    save: jest.fn(async () => booking),
  };
  const repository = {
    findLinkedBooking: jest.fn().mockResolvedValue(booking),
    withLockedBooking: jest.fn(async (_id, work) => {
      inTransaction = true;
      try {
        return await work(tx);
      } finally {
        inTransaction = false;
      }
    }),
  };
  const payments = {
    handleFlexPayCallback: jest.fn().mockResolvedValue(payment),
    formatLogPayload: () => 'test',
  };
  const effects = {
    invalidateBookingCaches: jest.fn(async () => {
      expect(inTransaction).toBe(false);
    }),
    finalizeCompletedBooking: jest.fn(async () => {
      expect(inTransaction).toBe(false);
    }),
  };
  const service = new BookingPaymentsService(
    repository as any,
    payments as any,
    new ConfigService({}),
  );
  return { booking, payment, tx, repository, payments, effects, service };
}

describe('booking electronic payment use case', () => {
  it('verifies the provider callback before accessing bookings', async () => {
    const f = fixture();
    f.payments.handleFlexPayCallback.mockRejectedValue(new Error('unverified'));
    await expect(
      f.service.handleFlexPayCallback({} as any, f.effects),
    ).rejects.toThrow('unverified');
    expect(f.repository.findLinkedBooking).not.toHaveBeenCalled();
    expect(f.repository.withLockedBooking).not.toHaveBeenCalled();
    expect(f.effects.finalizeCompletedBooking).not.toHaveBeenCalled();
  });
  it('rejects a callback for a different payment purpose before booking lookup', async () => {
    const f = fixture();
    f.payment.relatedEntityType = 'subscription';
    await expect(
      f.service.handleFlexPayCallback({} as any, f.effects),
    ).rejects.toMatchObject({ status: 400 });
    expect(f.repository.findLinkedBooking).not.toHaveBeenCalled();
  });
  it('does not acknowledge a callback when the linked booking is absent', async () => {
    const f = fixture();
    f.repository.findLinkedBooking.mockResolvedValue(null);
    await expect(
      f.service.handleFlexPayCallback({} as any, f.effects),
    ).rejects.toMatchObject({ status: 404 });
    expect(f.repository.withLockedBooking).not.toHaveBeenCalled();
  });
  it('rereads the authoritative booking and performs effects only after commit', async () => {
    const f = fixture();
    const stale = { ...f.booking, paymentAmount: 1 };
    const saved = await f.service.applyPaymentToBooking(
      stale,
      f.payment,
      f.effects,
    );
    expect(saved).toBe(f.booking);
    expect(saved.paymentStatus).toBe(BookingPaymentStatus.SUCCEEDED);
    expect(f.repository.withLockedBooking).toHaveBeenCalledWith(
      'booking',
      expect.any(Function),
    );
    expect(f.tx.save).toHaveBeenCalledTimes(1);
    expect(f.effects.invalidateBookingCaches).toHaveBeenCalledWith(f.booking);
    expect(f.effects.finalizeCompletedBooking).toHaveBeenCalledWith(f.booking);
  });
  it('flags a second verified payment without settling the booking again', async () => {
    const f = fixture();
    f.booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
    f.booking.paymentTransactionId = 'other-payment';
    await f.service.applyPaymentToBooking(f.booking, f.payment, f.effects);
    expect(f.tx.flagPaymentConflict).toHaveBeenCalledWith('payment');
    expect(f.tx.save).not.toHaveBeenCalled();
    expect(f.effects.finalizeCompletedBooking).not.toHaveBeenCalled();
  });
  it('does not launch effects after a rolled-back write', async () => {
    const f = fixture();
    f.tx.save.mockRejectedValue(new Error('rollback'));
    await expect(
      f.service.applyPaymentToBooking(f.booking, f.payment, f.effects),
    ).rejects.toThrow('rollback');
    expect(f.effects.invalidateBookingCaches).not.toHaveBeenCalled();
    expect(f.effects.finalizeCompletedBooking).not.toHaveBeenCalled();
  });
  it('does not downgrade a paid booking when a delayed failed callback arrives', async () => {
    const f = fixture();
    f.booking.paymentStatus = BookingPaymentStatus.SUCCEEDED;
    f.payment.status = PaymentStatus.FAILED;
    await f.service.applyPaymentToBooking(
      { ...f.booking, paymentStatus: BookingPaymentStatus.PENDING },
      f.payment,
      f.effects,
    );
    expect(f.booking.paymentStatus).toBe(BookingPaymentStatus.SUCCEEDED);
    expect(f.tx.save).not.toHaveBeenCalled();
  });
  it('scopes status lookups to the authenticated passenger', async () => {
    const f = fixture();
    await f.service.findBookingForPayment(f.payment, 'passenger');
    expect(f.repository.findLinkedBooking).toHaveBeenCalledWith(
      f.payment,
      'passenger',
    );
  });
  it('does not retain effects from one call in the singleton', async () => {
    const f = fixture();
    const other = {
      invalidateBookingCaches: jest.fn(),
      finalizeCompletedBooking: jest.fn(),
    };
    await f.service.applyPaymentToBooking(f.booking, f.payment, f.effects);
    await f.service.applyPaymentToBooking(f.booking, f.payment, other);
    expect(f.effects.finalizeCompletedBooking).toHaveBeenCalledTimes(1);
    expect(other.finalizeCompletedBooking).toHaveBeenCalledTimes(1);
  });
});

describe('booking payment persistence boundary', () => {
  it('applies passenger scope to every alternative linkage', async () => {
    const bookings = { findOne: jest.fn() };
    const repo = new TypeOrmBookingPaymentRepository(
      bookings as any,
      {} as any,
    );
    await repo.findLinkedBooking(
      { id: 'payment', reference: 'ref', relatedEntityId: 'booking' },
      'passenger',
    );
    expect(bookings.findOne.mock.calls[0][0].where).toEqual([
      { paymentTransactionId: 'payment', passengerId: 'passenger' },
      { paymentReference: 'ref', passengerId: 'passenger' },
      { id: 'booking', passengerId: 'passenger' },
    ]);
  });
  it('reads under a write lock and never exposes the manager through the port', async () => {
    const booking = { id: 'booking', tripId: 'trip' };
    const manager = {
      findOne: jest.fn().mockResolvedValue(booking),
      save: jest.fn(),
    };
    const db = { transaction: jest.fn((work) => work(manager)) };
    const repo = new TypeOrmBookingPaymentRepository({} as any, db as any);
    await repo.withLockedBooking('booking', async (tx) => {
      expect(tx).not.toHaveProperty('manager');
      expect(tx).not.toHaveProperty('query');
      expect(tx.booking).toBe(booking);
      return tx.booking;
    });
    expect(manager.findOne).toHaveBeenCalledWith(Booking, {
      where: { id: 'booking' },
      lock: { mode: 'pessimistic_write' },
    });
  });
});
