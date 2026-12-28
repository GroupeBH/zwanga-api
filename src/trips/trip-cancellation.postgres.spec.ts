import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { User } from '../users/entities/user.entity';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import {
  PaymentMethod,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { WalletService } from '../wallet/wallet.service';
import {
  WalletAccount,
  WalletAccountType,
} from '../wallet/entities/wallet-account.entity';
import {
  WalletLedgerEntry,
  WalletLedgerEntryType,
} from '../wallet/entities/wallet-ledger-entry.entity';
import { DriverEarning } from '../driver-settlements/entities/driver-earning.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { TransactionalNotificationsSubscriber } from '../notifications/transactional-notifications.subscriber';
import { Trip, TripStatus } from './entities/trip.entity';
import { cancelPublishedTrip } from './cancel-published-trip.repository';
import { withBookableTrip } from '../bookings/bookable-trip-transaction';
import { claimBookingPayment } from '../payments/booking-payment-claim';
import { ChangeBookingStatusService } from '../bookings/commands/change-booking-status.service';
import { TypeOrmBookingDecisionRepository } from '../bookings/repositories/typeorm-booking-decision.repository';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'atomic published-trip cancellation on disposable PostgreSQL',
  () => {
    jest.setTimeout(180000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let wallet: WalletService;
    let subscriber: TransactionalNotificationsSubscriber;
    let protection: { restore(): void; count(): number } | undefined;
    beforeAll(async () => {
      Logger.overrideLogger(false);
      db = await cluster.start();
      protection = require('../../test/load/isolation.cjs').restrictConnections(
        [(db.options as { port: number }).port],
      );
      db.setOptions({ entities: typeOrmEntities });
      await (
        db as unknown as { buildMetadatas(): Promise<void> }
      ).buildMetadatas();
      await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      subscriber = new TransactionalNotificationsSubscriber(db);
      wallet = new WalletService(
        db.getRepository(WalletAccount),
        db.getRepository(WalletLedgerEntry),
        db.getRepository(User),
        db,
        new ConfigService({}),
        {} as never,
      );
    });
    afterAll(async () => {
      subscriber?.onModuleDestroy();
      protection?.restore();
      await cluster.stop();
    });
    afterEach(() => expect(protection?.count()).toBe(0));

    async function fixture() {
      const [driver, passenger] = await db.getRepository(User).save([
        { firstName: 'Synthetic', lastName: 'Driver' },
        { firstName: 'Synthetic', lastName: 'Passenger' },
      ]);
      const trip = await db.getRepository(Trip).save({
        driverId: driver.id,
        departureLocation: 'Synthetic A',
        arrivalLocation: 'Synthetic B',
        departureDate: new Date(),
        totalSeats: 4,
        availableSeats: 2,
        pricePerSeat: 1500,
        status: TripStatus.ACTIVE,
        startedAt: new Date(),
      });
      const book = (override: Partial<Booking> = {}) =>
        db.getRepository(Booking).save({
          tripId: trip.id,
          passengerId: passenger.id,
          status: BookingStatus.ACCEPTED,
          paymentMode: TripPaymentMode.CASH,
          paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
          paymentAmount: 1500,
          grossPaymentAmount: 1500,
          ...override,
        });
      const cancel = () =>
        cancelPublishedTrip(
          db.getRepository(Trip),
          trip.id,
          driver.id,
          (booking, manager) => wallet.refundBookingPayment(booking, manager),
        );
      const notices = () =>
        db
          .getRepository(Notification)
          .createQueryBuilder('n')
          .where('n."eventKey" LIKE :prefix', {
            prefix: `trip-cancelled:${trip.id}:%`,
          })
          .getMany();
      const current = () =>
        db.getRepository(Trip).findOneByOrFail({ id: trip.id });
      const balance = () =>
        db
          .getRepository(WalletAccount)
          .findOneByOrFail({ userId: passenger.id });
      const refunds = () =>
        db.getRepository(WalletLedgerEntry).countBy({
          userId: passenger.id,
          type: WalletLedgerEntryType.BOOKING_REFUND,
        });
      async function paid(override: Partial<Booking> = {}) {
        const booking = await book({
          paymentMode: TripPaymentMode.POINTS,
          paymentStatus: BookingPaymentStatus.SUCCEEDED,
          paidAt: new Date(),
          ...override,
        });
        let account = await db
          .getRepository(WalletAccount)
          .findOneBy({ userId: passenger.id });
        account ??= await db.getRepository(WalletAccount).save({
          userId: passenger.id,
          type: WalletAccountType.POINTS,
          currency: 'PTS',
          balance: 20,
          withdrawableBalance: 10,
        });
        await db.getRepository(WalletLedgerEntry).save({
          accountId: account.id,
          userId: passenger.id,
          accountType: WalletAccountType.POINTS,
          type: WalletLedgerEntryType.BOOKING_PAYMENT,
          amount: -150,
          withdrawableAmount: -100,
          balanceAfter: 20,
          currency: 'PTS',
          relatedEntityType: 'booking',
          relatedEntityId: booking.id,
        });
        return booking;
      }
      return {
        driver,
        passenger,
        trip,
        book,
        cancel,
        notices,
        current,
        balance,
        refunds,
        paid,
      };
    }
    it('a pause reminder cannot cancel a resumed ride, another pause or a boarding', async () => {
      const f = await fixture();
      const trips = db.getRepository(Trip);
      const cancelPause = (version: string) => cancelPublishedTrip(trips, f.trip.id, f.driver.id,
        (booking, manager) => wallet.refundBookingPayment(booking, manager), version);
      await trips.update(f.trip.id, { status: TripStatus.PENDING, updatedAt: new Date(Date.now() - 3600000) });
      const old = (await f.current()).updatedAt.toISOString();
      await trips.update(f.trip.id, { status: TripStatus.ACTIVE });
      await expect(cancelPause(old)).rejects.toMatchObject({ status: 409 });
      await trips.update(f.trip.id, { status: TripStatus.PENDING });
      await expect(cancelPause(old)).rejects.toMatchObject({ status: 409 });
      await f.book({ pickedUp: true });
      await expect(cancelPause((await f.current()).updatedAt.toISOString())).rejects.toMatchObject({ status: 400 });
      expect((await f.current()).status).toBe(TripStatus.PENDING);
      expect(await f.notices()).toHaveLength(0);
    });

    it('a current pause can be cancelled once, retaining history', async () => {
      const f = await fixture();
      const trips = db.getRepository(Trip);
      await trips.update(f.trip.id, { status: TripStatus.PENDING });
      const version = (await f.current()).updatedAt.toISOString();
      await f.book();
      const cancelPause = () => cancelPublishedTrip(trips, f.trip.id, f.driver.id,
        (booking, manager) => wallet.refundBookingPayment(booking, manager), version);
      await cancelPause();
      await cancelPause();
      expect((await f.current()).status).toBe(TripStatus.CANCELLED);
      const recipients = (await f.notices()).map(notice => notice.userId);
      expect(recipients.sort()).toEqual([f.driver.id, f.passenger.id].sort());
    });

    async function waitForLock() {
      for (let n = 0; n < 100; n++) {
        const [row] =
          await db.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock') AS waiting`);
        if (row.waiting) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      throw new Error('Expected a real concurrent SQL lock wait');
    }

    it('cancels pending and accepted bookings together, preserves past history and releases the subsidy', async () => {
      const f = await fixture();
      const accepted = await f.book({
        firstTripSubsidyApplied: true,
        paymentAmount: 600,
        zwangaSubsidyAmount: 900,
        passengerPaymentRate: 0.4,
      });
      const pending = await f.book({ status: BookingStatus.PENDING });
      const past = await f.book({ status: BookingStatus.REJECTED });
      await f.cancel();
      expect(await f.current()).toMatchObject({
        status: TripStatus.CANCELLED,
        availableSeats: 4,
        startedAt: f.trip.startedAt,
      });
      expect(
        await db.getRepository(Booking).findOneByOrFail({ id: accepted.id }),
      ).toMatchObject({
        status: BookingStatus.CANCELLED,
        firstTripSubsidyApplied: false,
        paymentAmount: '1500.00',
        zwangaSubsidyAmount: '0.00',
      });
      expect(
        (await db.getRepository(Booking).findOneByOrFail({ id: pending.id }))
          .status,
      ).toBe(BookingStatus.CANCELLED);
      expect(
        (await db.getRepository(Booking).findOneByOrFail({ id: past.id }))
          .status,
      ).toBe(BookingStatus.REJECTED);
      expect(await f.notices()).toHaveLength(3);
      expect(await f.refunds()).toBe(0);
    });
    it('refunds the exact original purchased/free token allocation atomically', async () => {
      const f = await fixture();
      const booking = await f.paid();
      await f.cancel();
      expect(await f.balance()).toMatchObject({
        balance: '170.00',
        withdrawableBalance: '110.00',
      });
      expect(await f.refunds()).toBe(1);
      expect(
        await db.getRepository(Booking).findOneByOrFail({ id: booking.id }),
      ).toMatchObject({
        status: BookingStatus.CANCELLED,
        paymentStatus: BookingPaymentStatus.CANCELLED,
        paidAt: null,
      });
      expect(await f.notices()).toHaveLength(2);
    });
    it('recovers a token debit even if its booking payment status was not saved', async () => {
      const f = await fixture();
      await f.paid({
        paymentStatus: BookingPaymentStatus.PENDING,
        paidAt: null,
      });
      await f.cancel();
      expect(await f.refunds()).toBe(1);
    });
    it('does not credit a refund twice under simultaneous calls', async () => {
      const f = await fixture();
      await f.paid();
      await Promise.all([f.cancel(), f.cancel()]);
      expect(await f.refunds()).toBe(1);
      expect(await f.balance()).toMatchObject({
        balance: '170.00',
        withdrawableBalance: '110.00',
      });
      expect(await f.notices()).toHaveLength(2);
    });
    it('does not re-credit a booking whose token refund already exists', async () => {
      const f = await fixture();
      const booking = await f.paid();
      await db.transaction((manager) =>
        wallet.refundBookingPayment(booking, manager),
      );
      await f.cancel();
      expect(await f.refunds()).toBe(1);
      expect(await f.balance()).toMatchObject({
        balance: '170.00',
        withdrawableBalance: '110.00',
      });
    });
    it('refunds only the residual debit after a prior fare adjustment', async () => {
      const f = await fixture();
      const booking = await f.paid();
      const account = await f.balance();
      await db
        .getRepository(WalletAccount)
        .update(account.id, { balance: 70, withdrawableBalance: 10 });
      await db.getRepository(WalletLedgerEntry).save({
        accountId: account.id,
        userId: f.passenger.id,
        accountType: WalletAccountType.POINTS,
        type: WalletLedgerEntryType.BOOKING_FARE_ADJUSTMENT,
        amount: 50,
        withdrawableAmount: 0,
        balanceAfter: 70,
        currency: 'PTS',
        relatedEntityType: 'booking',
        relatedEntityId: booking.id,
      });
      await f.cancel();
      expect(await f.balance()).toMatchObject({
        balance: '170.00',
        withdrawableBalance: '110.00',
      });
      expect(
        await db.getRepository(WalletLedgerEntry).findOneByOrFail({
          relatedEntityId: booking.id,
          type: WalletLedgerEntryType.BOOKING_REFUND,
        }),
      ).toMatchObject({ amount: '100.00' });
    });
    it('blocks an alleged token payment without its ledger and rolls back everything', async () => {
      const f = await fixture();
      await f.paid();
      await f.book({
        paymentMode: TripPaymentMode.POINTS,
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
      });
      await expect(f.cancel()).rejects.toMatchObject({ status: 400 });
      expect(await f.refunds()).toBe(0);
      expect(await f.balance()).toMatchObject({ balance: '20.00' });
      expect((await f.current()).status).toBe(TripStatus.ACTIVE);
      expect(await f.notices()).toHaveLength(0);
    });

    it.each([
      { pickedUp: true },
      { pickedUpAt: new Date() },
      { pickedUpConfirmedAt: new Date() },
      { droppedOff: true },
      { status: BookingStatus.BOARDING_UNCERTAIN },
      {
        rideDeclarations: {
          pickup: {
            driver: {
              eventId: 'synthetic',
              decision: 'confirm',
              occurredAt: new Date().toISOString(),
              receivedAt: new Date().toISOString(),
            },
          },
        },
      },
      { status: BookingStatus.NO_SHOW, pickedUpAt: new Date() },
    ] as Partial<Booking>[])(
      'rechecks boarding evidence under lock: %p',
      async (override) => {
        const f = await fixture();
        await f.book(override);
        await expect(f.cancel()).rejects.toMatchObject({ status: 400 });
        expect((await f.current()).status).toBe(TripStatus.ACTIVE);
        expect(await f.notices()).toHaveLength(0);
      },
    );
    it.each([TripStatus.COMPLETED, TripStatus.EXPIRED])(
      'cannot reopen terminal trip %s',
      async (status) => {
        const f = await fixture();
        await db.getRepository(Trip).update(f.trip.id, { status });
        await expect(f.cancel()).rejects.toMatchObject({ status: 400 });
        expect((await f.current()).status).toBe(status);
      },
    );
    it('checks ownership and request linkage before any effects', async () => {
      const f = await fixture();
      await expect(
        cancelPublishedTrip(
          db.getRepository(Trip),
          f.trip.id,
          f.passenger.id,
          async () => true,
        ),
      ).rejects.toMatchObject({ status: 404 });
      await db
        .getRepository(Trip)
        .update(f.trip.id, { tripRequestId: 'synthetic-request' });
      await expect(f.cancel()).rejects.toMatchObject({ status: 400 });
      expect(await f.notices()).toHaveLength(0);
    });
    it.each([
      PaymentStatus.PENDING,
      PaymentStatus.INITIATED,
      PaymentStatus.SUCCEEDED,
    ])('preserves an unlinked provider payment in %s', async (status) => {
      const f = await fixture();
      const booking = await f.book();
      const payment = await db.getRepository(PaymentTransaction).save({
        userId: f.passenger.id,
        method: PaymentMethod.MOBILE_MONEY,
        status,
        amount: 1500,
        currency: 'CDF',
        reference: `synthetic-${booking.id}`,
        relatedEntityType: 'booking',
        relatedEntityId: booking.id,
      });
      await expect(f.cancel()).rejects.toMatchObject({
        response: { code: 'TRIP_CANCELLATION_PAYMENT_REVIEW_REQUIRED' },
      });
      expect(
        (
          await db
            .getRepository(PaymentTransaction)
            .findOneByOrFail({ id: payment.id })
        ).status,
      ).toBe(status);
      expect((await f.current()).status).toBe(TripStatus.ACTIVE);
      expect(await f.notices()).toHaveLength(0);
    });
    it('does not refund an already settled driver earning', async () => {
      const f = await fixture();
      const booking = await f.paid();
      await db.getRepository(DriverEarning).save({
        bookingId: booking.id,
        tripId: f.trip.id,
        passengerId: f.passenger.id,
        driverId: f.driver.id,
        paymentMode: TripPaymentMode.POINTS,
        grossAmount: 1500,
        commissionRate: 0.1,
        commissionAmount: 150,
        netAmount: 1350,
        currency: 'CDF',
      });
      await expect(f.cancel()).rejects.toMatchObject({ status: 409 });
      expect(await f.refunds()).toBe(0);
    });
    it('bounds abnormal legacy volumes without partially cancelling them', async () => {
      const f = await fixture();
      await db.transaction(async (manager) => {
        for (let i = 0; i < 101; i++)
          await manager.save(Booking, {
            tripId: f.trip.id,
            passengerId: f.passenger.id,
            status: BookingStatus.PENDING,
          });
      });
      await expect(f.cancel()).rejects.toMatchObject({
        response: { code: 'TRIP_CANCELLATION_TOO_MANY_BOOKINGS' },
      });
      expect(
        await db
          .getRepository(Booking)
          .countBy({ tripId: f.trip.id, status: BookingStatus.PENDING }),
      ).toBe(101);
      expect(await f.notices()).toHaveLength(0);
    });
    it.each(['booking', 'notification'])(
      'rolls back all bookings and refunds on a late %s write failure',
      async (failure) => {
        const f = await fixture();
        await f.paid();
        const second = await f.book();
        const table = failure === 'booking' ? 'bookings' : 'notifications';
        const condition =
          failure === 'booking'
            ? `NEW.id='${second.id}' AND NEW.status='cancelled'`
            : `NEW.data->>'tripId'='${f.trip.id}'`;
        await db.query(`CREATE FUNCTION audit_cancel_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'synthetic late write failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER audit_cancel_failure BEFORE ${failure === 'booking' ? 'UPDATE' : 'INSERT'} ON ${table}
      FOR EACH ROW EXECUTE FUNCTION audit_cancel_failure()`);
        try {
          await expect(f.cancel()).rejects.toThrow(
            'synthetic late write failure',
          );
          expect((await f.current()).status).toBe(TripStatus.ACTIVE);
          expect(
            await db
              .getRepository(Booking)
              .countBy({ tripId: f.trip.id, status: BookingStatus.ACCEPTED }),
          ).toBe(2);
          expect(await f.refunds()).toBe(0);
          expect(await f.balance()).toMatchObject({ balance: '20.00' });
          expect(await f.notices()).toHaveLength(0);
        } finally {
          await db.query(
            `DROP TRIGGER audit_cancel_failure ON ${table}; DROP FUNCTION audit_cancel_failure()`,
          );
        }
      },
    );
    it.each(['boarding', 'completion', 'insertion'])(
      'waits for concurrent %s and rereads committed state',
      async (action) => {
        const f = await fixture();
        const booking = await f.book();
        const writer = db.createQueryRunner();
        await writer.connect();
        await writer.startTransaction();
        let pending: Promise<unknown> | undefined;
        try {
          if (action === 'boarding')
            await writer.manager.update(Booking, booking.id, {
              pickedUpAt: new Date(),
            });
          if (action === 'completion')
            await writer.manager.update(Trip, f.trip.id, {
              status: TripStatus.COMPLETED,
            });
          if (action === 'insertion')
            await writer.manager.save(Booking, {
              tripId: f.trip.id,
              passengerId: f.passenger.id,
              status: BookingStatus.PENDING,
            });
          pending = f.cancel().then(
            (result) => result,
            (error) => error,
          );
          await waitForLock();
          await writer.commitTransaction();
          const result = await pending;
          if (action === 'insertion') {
            expect((result as { bookings: Booking[] }).bookings).toHaveLength(
              2,
            );
            expect(
              await db.getRepository(Booking).countBy({
                tripId: f.trip.id,
                status: BookingStatus.CANCELLED,
              }),
            ).toBe(2);
          } else {
            expect(result).toMatchObject({ status: 400 });
            expect(await f.notices()).toHaveLength(0);
          }
        } finally {
          if (writer.isTransactionActive) await writer.rollbackTransaction();
          await writer.release();
          await pending;
        }
      },
    );
    it.each(['payment', 'acceptance'] as const)(
      'a concurrent %s cannot reopen or charge a cancelled booking',
      async (action) => {
        const f = await fixture();
        const booking = await f.book({
          status:
            action === 'payment'
              ? BookingStatus.ACCEPTED
              : BookingStatus.PENDING,
          paymentMode: TripPaymentMode.ELECTRONIC,
          paymentStatus: BookingPaymentStatus.PENDING,
        });
        const writer = db.createQueryRunner();
        await writer.connect();
        await writer.startTransaction();
        let pending: Promise<unknown> | undefined;
        try {
          await cancelPublishedTrip(
            writer.manager.getRepository(Trip),
            f.trip.id,
            f.driver.id,
            (item, manager) => wallet.refundBookingPayment(item, manager),
          );
          const payments = db.getRepository(PaymentTransaction);
          const work =
            action === 'payment'
              ? claimBookingPayment(
                  payments,
                  payments.create({
                    userId: f.passenger.id,
                    method: PaymentMethod.MOBILE_MONEY,
                    amount: 1500,
                    currency: 'CDF',
                    purpose: 'trip_booking',
                    relatedEntityType: 'booking',
                    relatedEntityId: booking.id,
                    reference: `synthetic-${booking.id}`,
                  }),
                )
              : new ChangeBookingStatusService(
                  new TypeOrmBookingDecisionRepository(
                    db.getRepository(Booking),
                  ),
                  new ConfigService({}),
                ).execute(booking.id, f.driver.id, {
                  status: BookingStatus.ACCEPTED,
                });
          pending = work.then(
            () => 'unexpected success',
            (error) => error,
          );
          await waitForLock();
          await writer.commitTransaction();
          expect(await pending).toMatchObject({
            status: action === 'payment' ? 409 : 400,
          });
          expect(
            (
              await db
                .getRepository(Booking)
                .findOneByOrFail({ id: booking.id })
            ).status,
          ).toBe(BookingStatus.CANCELLED);
          expect(await payments.countBy({ relatedEntityId: booking.id })).toBe(
            0,
          );
          expect(await f.notices()).toHaveLength(2);
        } finally {
          if (writer.isTransactionActive) await writer.rollbackTransaction();
          await writer.release();
          await pending;
        }
      },
    );
    it('prevents a booking from being created after cancellation wins the lock', async () => {
      const f = await fixture();
      const writer = db.createQueryRunner();
      await writer.connect();
      await writer.startTransaction();
      let pending: Promise<unknown> | undefined;
      try {
        await cancelPublishedTrip(
          writer.manager.getRepository(Trip),
          f.trip.id,
          f.driver.id,
          (booking, manager) => wallet.refundBookingPayment(booking, manager),
        );
        pending = withBookableTrip(
          db.getRepository(Trip),
          f.trip.id,
          1,
          (manager) =>
            manager.save(Booking, {
              tripId: f.trip.id,
              passengerId: f.passenger.id,
            }),
        ).then(
          () => 'unexpected success',
          (error) => error,
        );
        await waitForLock();
        await writer.commitTransaction();
        expect(await pending).toMatchObject({ status: 400 });
        expect(
          await db.getRepository(Booking).countBy({ tripId: f.trip.id }),
        ).toBe(0);
      } finally {
        if (writer.isTransactionActive) await writer.rollbackTransaction();
        await writer.release();
        await pending;
      }
    });
  },
);
