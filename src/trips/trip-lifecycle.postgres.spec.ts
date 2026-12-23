import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { User } from '../users/entities/user.entity';
import {
  PaymentMethod,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { Trip, TripStatus } from './entities/trip.entity';
import { withdrawTripPublication } from './trip-publication.repository';
import { pauseTripBeforePickup } from './pause-trip.repository';
import { saveTripDetailsUpdate } from './save-trip-details-update';
import {
  lockTripBookingCreation,
  withBookableTrip,
} from '../bookings/bookable-trip-transaction';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'trip withdrawal / lifecycle on isolated PostgreSQL',
  () => {
    jest.setTimeout(180000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let protection: { restore(): void; count(): number } | undefined;
    beforeAll(async () => {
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
    });
    afterAll(async () => {
      protection?.restore();
      await cluster.stop();
    });

    async function fixture(status = TripStatus.PENDING) {
      const [driver, passenger] = await db.getRepository(User).save([
        { firstName: 'Synthetic', lastName: 'Driver' },
        { firstName: 'Synthetic', lastName: 'Passenger' },
      ]);
      const trip = await db.getRepository(Trip).save({
        driverId: driver.id,
        departureLocation: 'Synthetic A',
        arrivalLocation: 'Synthetic B',
        departureDate: new Date(Date.now() + 3600000),
        totalSeats: 3,
        availableSeats: 3,
        pricePerSeat: 0,
        isFree: true,
        status,
        startedAt: status === TripStatus.ACTIVE ? new Date() : null,
      });
      const booking = (override: Partial<Booking> = {}) =>
        db.getRepository(Booking).create({
          tripId: trip.id,
          passengerId: passenger.id,
          numberOfSeats: 1,
          status: BookingStatus.REJECTED,
          paymentStatus: BookingPaymentStatus.NOT_REQUIRED,
          ...override,
        });
      return {
        trip,
        passenger,
        booking,
        withdraw: () =>
          withdrawTripPublication(db.getRepository(Trip), trip.id, driver.id),
        pause: () =>
          pauseTripBeforePickup(db.getRepository(Trip), trip.id, driver.id),
        current: () => db.getRepository(Trip).findOneByOrFail({ id: trip.id }),
      };
    }

    async function waitForLock() {
      // Observe the blocked SQL before releasing the first transaction; no race
      // assertions based solely on arbitrary timing or mocked repository calls.
      for (let n = 0; n < 100; n++) {
        const [row] =
          await db.query(`SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock') AS waiting`);
        if (row.waiting) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      throw new Error('Expected a concurrent SQL lock wait');
    }

    it('retires the publication but preserves rejected booking rows and history', async () => {
      const f = await fixture();
      const booking = await db.getRepository(Booking).save(f.booking());
      const before = await db
        .getRepository(Booking)
        .findOneByOrFail({ id: booking.id });
      await f.withdraw();
      expect((await f.current()).status).toBe(TripStatus.CANCELLED);
      expect(
        await db.getRepository(Booking).findOneByOrFail({ id: booking.id }),
      ).toEqual(before);
      await expect(f.withdraw()).rejects.toMatchObject({ status: 400 });
    });

    it.each([
      BookingStatus.PENDING,
      BookingStatus.ACCEPTED,
      BookingStatus.BOARDING_UNCERTAIN,
      BookingStatus.NO_SHOW,
      BookingStatus.COMPLETED,
    ])('does not withdraw with booking status %s', async (status) => {
      const f = await fixture();
      const booking = await db
        .getRepository(Booking)
        .save(f.booking({ status }));
      await expect(f.withdraw()).rejects.toMatchObject({
        response: { code: 'TRIP_WITHDRAWAL_HAS_BOOKINGS' },
      });
      expect((await f.current()).status).toBe(TripStatus.PENDING);
      expect(
        await db.getRepository(Booking).findOneBy({ id: booking.id }),
      ).toMatchObject({ status });
    });

    it.each([
      { paymentStatus: BookingPaymentStatus.SUCCEEDED },
      { paymentStatus: BookingPaymentStatus.INITIATED },
      { paymentStatus: BookingPaymentStatus.PENDING },
      { paidAt: new Date() },
      { cashReceivedAt: new Date() },
      { paymentReference: 'synthetic-provider-reference' },
      { pickedUpAt: new Date() },
      { droppedOffAt: new Date() },
    ])(
      'preserves financially or operationally protected inactive records %p',
      async (override) => {
        const f = await fixture();
        const booking = await db
          .getRepository(Booking)
          .save(f.booking({ status: BookingStatus.CANCELLED, ...override }));
        const before = await db
          .getRepository(Booking)
          .findOneByOrFail({ id: booking.id });
        await expect(f.withdraw()).rejects.toMatchObject({
          response: { code: 'TRIP_WITHDRAWAL_HAS_BOOKINGS' },
        });
        expect(
          await db.getRepository(Booking).findOneByOrFail({ id: booking.id }),
        ).toEqual(before);
        expect((await f.current()).status).toBe(TripStatus.PENDING);
      },
    );

    it.each([
      TripStatus.ACTIVE,
      TripStatus.COMPLETED,
      TripStatus.CANCELLED,
      TripStatus.EXPIRED,
    ])('never withdraws %s', async (status) => {
      const f = await fixture(status);
      await expect(f.withdraw()).rejects.toMatchObject({ status: 400 });
      expect((await f.current()).status).toBe(status);
    });

    it('rejects another owner without touching the trip', async () => {
      const f = await fixture();
      await expect(
        withdrawTripPublication(
          db.getRepository(Trip),
          f.trip.id,
          f.passenger.id,
        ),
      ).rejects.toMatchObject({ status: 404 });
      expect((await f.current()).status).toBe(TripStatus.PENDING);
    });

    it('preserves a linked captured payment and its booking byte for byte', async () => {
      const f = await fixture();
      const payment = await db.getRepository(PaymentTransaction).save({
        userId: f.passenger.id,
        method: PaymentMethod.MOBILE_MONEY,
        status: PaymentStatus.SUCCEEDED,
        amount: 1500,
        currency: 'CDF',
        reference: `synthetic-${f.trip.id}`,
        paidAt: new Date(),
      });
      const booking = await db.getRepository(Booking).save(
        f.booking({
          status: BookingStatus.CANCELLED,
          paymentStatus: BookingPaymentStatus.SUCCEEDED,
          paymentTransactionId: payment.id,
          paidAt: new Date(),
          paymentAmount: 1500,
        }),
      );
      const before = await db
        .getRepository(PaymentTransaction)
        .findOneByOrFail({ id: payment.id });
      const beforeBooking = await db
        .getRepository(Booking)
        .findOneByOrFail({ id: booking.id });
      await expect(f.withdraw()).rejects.toMatchObject({ status: 400 });
      expect(
        await db
          .getRepository(PaymentTransaction)
          .findOneByOrFail({ id: payment.id }),
      ).toEqual(before);
      expect(
        await db.getRepository(Booking).findOneByOrFail({ id: booking.id }),
      ).toEqual(beforeBooking);
    });

    it('cannot withdraw a paused trip that was already started', async () => {
      const f = await fixture(TripStatus.ACTIVE);
      const result = await f.pause();
      expect(result.trip.startedAt).toEqual(f.trip.startedAt);
      await expect(f.withdraw()).rejects.toMatchObject({ status: 400 });
    });

    it.each([false, true])(
      'booking committed first prevents withdrawal (advisory=%s)',
      async (useAdvisory) => {
        const f = await fixture();
        const writer = db.createQueryRunner();
        await writer.connect();
        await writer.startTransaction();
        let pending: Promise<unknown> | undefined;
        try {
          if (useAdvisory)
            await lockTripBookingCreation(writer.manager, f.trip.id);
          // Without the advisory lock, the real FK KEY SHARE must still serialize us.
          await writer.manager.save(
            Booking,
            f.booking({ status: BookingStatus.ACCEPTED }),
          );
          pending = f.withdraw().then(
            () => 'unexpected-success',
            (error) => error,
          );
          await waitForLock();
          await writer.commitTransaction();
          expect(await pending).toMatchObject({
            response: { code: 'TRIP_WITHDRAWAL_HAS_BOOKINGS' },
          });
          expect((await f.current()).status).toBe(TripStatus.PENDING);
        } finally {
          if (writer.isTransactionActive) await writer.rollbackTransaction();
          await writer.release();
          await pending;
        }
      },
    );

    it('a withdrawn publication is not bookable; an overlapping insert cannot commit', async () => {
      const f = await fixture();
      const writer = db.createQueryRunner();
      await writer.connect();
      await writer.startTransaction();
      let pending: Promise<unknown> | undefined;
      try {
        // Exercise the actual withdrawal repository within an outer transaction.
        await withdrawTripPublication(
          writer.manager.getRepository(Trip),
          f.trip.id,
          f.trip.driverId,
        );
        pending = withBookableTrip(
          db.getRepository(Trip),
          f.trip.id,
          1,
          (manager) =>
            manager.save(Booking, f.booking({ status: BookingStatus.PENDING })),
        ).then(
          () => 'unexpected-success',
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

    it.each(['edit', 'pause'] as const)(
      'a waiting %s cannot reopen a concurrently completed trip',
      async (command) => {
        const f = await fixture(TripStatus.ACTIVE);
        const writer = db.createQueryRunner();
        await writer.connect();
        await writer.startTransaction();
        let pending: Promise<unknown> | undefined;
        try {
          await writer.manager.update(Trip, f.trip.id, {
            status: TripStatus.COMPLETED,
          });
          pending = (
            command === 'pause'
              ? f.pause()
              : saveTripDetailsUpdate(db.getRepository(Trip), f.trip, {
                  ...f.trip,
                  description: 'late edit',
                })
          ).then(
            () => 'unexpected-success',
            (error) => error,
          );
          await waitForLock();
          await writer.commitTransaction();
          expect(await pending).toMatchObject({ status: 400 });
          expect((await f.current()).status).toBe(TripStatus.COMPLETED);
          expect((await f.current()).description).not.toBe('late edit');
        } finally {
          if (writer.isTransactionActive) await writer.rollbackTransaction();
          await writer.release();
          await pending;
        }
      },
    );

    it('two pauses yield one transition and one recipient list', async () => {
      const f = await fixture(TripStatus.ACTIVE);
      await db
        .getRepository(Booking)
        .save(f.booking({ status: BookingStatus.ACCEPTED }));
      const results = await Promise.allSettled([f.pause(), f.pause()]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      const result = results.find(
        (r) => r.status === 'fulfilled',
      ) as PromiseFulfilledResult<Awaited<ReturnType<typeof f.pause>>>;
      expect(result.value.acceptedBookings.map((b) => b.passengerId)).toEqual([
        f.passenger.id,
      ]);
      expect((await f.current()).startedAt).toEqual(f.trip.startedAt);
    });

    it.each([
      { pickedUpAt: new Date() },
      { status: BookingStatus.BOARDING_UNCERTAIN },
    ])('pause rejects protected passengers %p', async (override) => {
      const f = await fixture(TripStatus.ACTIVE);
      await db
        .getRepository(Booking)
        .save(f.booking({ status: BookingStatus.ACCEPTED, ...override }));
      await expect(f.pause()).rejects.toMatchObject({ status: 400 });
      expect((await f.current()).status).toBe(TripStatus.ACTIVE);
    });

    it('rollback keeps the publication bookable and all original history', async () => {
      const f = await fixture();
      await expect(
        db.transaction(async (manager) => {
          await withdrawTripPublication(
            manager.getRepository(Trip),
            f.trip.id,
            f.trip.driverId,
          );
          throw new Error('synthetic rollback');
        }),
      ).rejects.toThrow('synthetic rollback');
      expect((await f.current()).status).toBe(TripStatus.PENDING);
    });

    it('made no external network calls', () => {
      expect(protection?.count()).toBe(0);
    });
  },
);
