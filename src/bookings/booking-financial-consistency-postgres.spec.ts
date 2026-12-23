import { BadRequestException, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityTarget } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { CacheService } from '../common/services/cache.service';
import { typeOrmEntities } from '../database/entities';
import { ReconcileFlexPayDeposits1780000067000 } from '../database/migrations/1780000067000-ReconcileFlexPayDeposits';
import { FinancialRecovery1780000083000 } from '../database/migrations/1780000083000-FinancialRecovery';
import { PaymentReconciliationReview1780000167000 } from '../database/migrations/1780000167000-PaymentReconciliationReview';
import { MixedTokensCash1780000089000 } from '../database/migrations/1780000089000-MixedTokensCash';
import { TokenCashFallback1780000091000 } from '../database/migrations/1780000091000-TokenCashFallback';
import { BookingPriceProposal1780000113000 } from '../database/migrations/1780000113000-BookingPriceProposal';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from './entities/booking.entity';
import { BookingsService } from './bookings.service';
import { BookingPaymentsService } from './payments/booking-payments.service';
import { TypeOrmBookingPaymentRepository } from './repositories/typeorm-booking-payment.repository';
import { CreateBookingService } from './commands/create-booking.service';
import { TypeOrmBookingCreationRepository } from './repositories/typeorm-booking-creation.repository';
import { BookingCreationLocationService } from './booking-creation-location.service';
import { TransactionalNotificationsSubscriber } from '../notifications/transactional-notifications.subscriber';
import { enqueueTransactionalNotification } from '../notifications/transactional-notification';
import { ChangeBookingStatusService } from './commands/change-booking-status.service';
import { TypeOrmBookingDecisionRepository } from './repositories/typeorm-booking-decision.repository';
import { TypeOrmBookingCancellationRepository } from './repositories/typeorm-booking-cancellation.repository';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { User } from '../users/entities/user.entity';
import { PaymentsService } from '../payments/payments.service';
import { PaymentGatewayUnavailableError } from '../payments/payment-provider.policy';
import { PaymentSettlementRegistry } from '../payments/payment-settlement.registry';
import {
  PaymentTransaction,
  PaymentStatus,
  PaymentProvider,
  PaymentMethod,
} from '../payments/entities/payment-transaction.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import { completeTripTransaction } from '../trips/complete-trip-transaction';
import {
  lockTripBookingCreation,
  withBookableTrip,
} from './bookable-trip-transaction';
import {
  WalletAccount,
  WalletAccountType,
} from '../wallet/entities/wallet-account.entity';
import {
  WalletLedgerEntry,
  WalletLedgerEntryType,
} from '../wallet/entities/wallet-ledger-entry.entity';
import { DriverEarning } from '../driver-settlements/entities/driver-earning.entity';
import { DriverSettlementsService } from '../driver-settlements/driver-settlements.service';

// CI already provides this opt-in. Fresh loopback DB only; no .env or live payment transport.
const bin = process.env.PAYOUT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'booking financial consistency on isolated PostgreSQL',
  () => {
    jest.setTimeout(180000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let protection: { restore(): void; count(): number } | undefined;
    const repo = <T extends object>(entity: EntityTarget<T>) =>
      db.getRepository(entity);
    const noop = async () => undefined;
    const logger = {
      log: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    };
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
      // Rewind the isolated, empty entity schema to the recovery migration's prerequisites.
      await db.query('ALTER TABLE referral_withdrawals DROP COLUMN "recoveryCheckedAt"');
      for (const migration of [
        new ReconcileFlexPayDeposits1780000067000(),
        new FinancialRecovery1780000083000(),
        new PaymentReconciliationReview1780000167000(),
      ]) {
        await db.transaction(manager => migration.up(manager.queryRunner!));
      }
      await db.query('ALTER TABLE bookings DROP COLUMN "proposedPricePerSeat"');
      await db.transaction(async manager => {
        await new BookingPriceProposal1780000113000().up(manager.queryRunner!);
      });
      // Exercise the existing cash/token guards too, not only the TypeORM schema.
      await db.query(
        'ALTER TABLE bookings DROP COLUMN "mixedTokenAmount", DROP COLUMN "mixedTokenQuantity", DROP COLUMN "mixedPaymentAt", DROP COLUMN "tokenCashFallbackAt"',
      );
      await db.transaction(async (manager) => {
        await new MixedTokensCash1780000089000().up(manager.queryRunner!);
        await new TokenCashFallback1780000091000().up(manager.queryRunner!);
      });
    });
    afterAll(async () => {
      protection?.restore();
      await cluster.stop();
    });
    afterEach(() => {
      expect(protection?.count()).toBe(0);
    });

    async function fixture(tokenValue = 10) {
      const driver = await repo(User).save({
        firstName: 'Synthetic',
        lastName: 'Driver',
      });
      const passenger = await repo(User).save({
        firstName: 'Synthetic',
        lastName: 'Passenger',
      });
      const trip = await repo(Trip).save({
        driverId: driver.id,
        departureLocation: 'A',
        arrivalLocation: 'B',
        departureDate: new Date(),
        totalSeats: 4,
        availableSeats: 4,
        pricePerSeat: 5000,
        status: TripStatus.ACTIVE,
      });
      const booking = await repo(Booking).save({
        tripId: trip.id,
        passengerId: passenger.id,
        numberOfSeats: 1,
        status: BookingStatus.COMPLETED,
        droppedOff: true,
        paymentMode: TripPaymentMode.ELECTRONIC,
        paymentStatus: BookingPaymentStatus.PENDING,
        paymentAmount: 5000,
        grossPaymentAmount: 5000,
        paymentCurrency: 'CDF',
        cashCommissionTokenValue: tokenValue,
      });
      const payments: any = Object.assign(
        new PaymentsService(
          repo(PaymentTransaction), { get: () => undefined } as never,
          {} as never, {} as never, new PaymentSettlementRegistry(),
        ),
        {
          logger,
          getProviderCallbackUrl: () => 'https://example.invalid/callback',
          initiateFlexPayDeposit: jest.fn(
            async (payment: PaymentTransaction) => {
              // Another connection can lock the booking while HTTP is in progress.
              await db.transaction(async (manager) => {
                await manager.query("SET LOCAL lock_timeout = '2s'");
                await manager.findOne(Booking, {
                  where: { id: booking.id },
                  lock: { mode: 'pessimistic_write' },
                });
              });
              return repo(PaymentTransaction).save({
                ...payment,
                status: PaymentStatus.INITIATED,
                orderNumber: randomUUID(),
              });
            },
          ),
        },
      );
      const settlements = new DriverSettlementsService(
        repo(DriverEarning),
        {} as never,
        repo(User),
        {} as never,
        repo(Booking),
        repo(Trip),
        { get: () => undefined } as never,
        {} as never,
        db,
        {} as never,
      );
      const service: any = Object.assign(
        Object.create(BookingsService.prototype),
        {
          logger,
          dataSource: db,
          bookingRepository: repo(Booking),
          decisions: new ChangeBookingStatusService(new TypeOrmBookingDecisionRepository(repo(Booking)), { get: () => undefined } as any),
          tripRepository: repo(Trip),
          paymentsService: payments,
          BOOKING_RELATED_ENTITY_TYPE: 'booking',
          getTripPaymentCurrency: () => 'CDF',
          getBookingFlexPayCallbackUrl: () =>
            'https://example.invalid/callback',
          applyFirstTripSubsidyPolicy: noop,
          cacheService: { del: jest.fn().mockResolvedValue(undefined) },
          finalizeCompletedBooking: jest.fn(),
          buildPaymentResponse: (b: Booking, p: PaymentTransaction) => ({
            booking: b,
            payment: p,
          }),
          logBookingPaymentResponse() {},
          driverSettlementsService: settlements,
          referralsService: { reverseBookingReward: jest.fn() },
          walletService: {
            payForBookingWithManager: jest.fn(() => {
              throw new Error('Recovery must never debit');
            }),
          },
        },
      );
      const pay = (method = PaymentMethod.MOBILE_MONEY) =>
        // Preserve the fixture's raw provider response; business code uses the real mapper.
        service.initiateBookingPayment(booking.id, passenger.id, {
          method,
          phone: '+243900000001',
        });
      service.bookingPayments = new BookingPaymentsService(
        new TypeOrmBookingPaymentRepository(repo(Booking), db), payments,
        { get: (key: string) => key === 'FLEXPAY_BOOKING_CALLBACK_URL' ? 'https://example.invalid/callback' : undefined } as any,
      );
      service.bookingPayments.buildPaymentResponse = service.buildPaymentResponse;
      service.bookingPayments.logBookingPaymentResponse = service.logBookingPaymentResponse;
      const load = () => repo(Booking).findOneByOrFail({ id: booking.id });
      const apply = (payment: PaymentTransaction) =>
        service.applyPaymentToBooking(booking, payment);
      return {
        service,
        payments,
        booking,
        trip,
        driver,
        passenger,
        pay,
        load,
        apply,
      };
    }

    describe('creation through domain repositories', () => {
      let subscriber: TransactionalNotificationsSubscriber;
      beforeAll(async () => {
        await db.query('CREATE TABLE booking_creation_selection_test (id uuid PRIMARY KEY, "bookingId" uuid)');
      });
      beforeEach(() => { subscriber = new TransactionalNotificationsSubscriber(db); });
      afterEach(() => { subscriber.onModuleDestroy(); });

      async function setCreationRoute(tripId: string) {
        await repo(Trip).update(tripId, {
          departurePoint: { type: 'Point', coordinates: [15.3, -4.3] },
          arrivalPoint: { type: 'Point', coordinates: [15.35, -4.3] },
        });
      }

      async function creationFixture() {
        const f = await fixture();
        await setCreationRoute(f.trip.id);
        const passenger = await repo(User).save({ firstName: 'Synthetic', lastName: 'Creator' });
        const repository = new TypeOrmBookingCreationRepository(repo(Booking), repo(Trip), repo(User));
        const locations = new BookingCreationLocationService({ getDirections: () => { throw Error('unexpected provider call'); } } as any);
        const command = new CreateBookingService(repository, locations, { get: () => undefined } as any, {} as any);
        const create = (scoped = repository) => command.execute(passenger.id, { tripId: f.trip.id, numberOfSeats: 2 }, scoped);
        const bookings = () => repo(Booking).find({ where: { passengerId: passenger.id, tripId: f.trip.id } });
        const notices = async () => Number((await db.query('SELECT count(*)::int AS count FROM notifications WHERE data->>\'tripId\'=$1', [f.trip.id]))[0].count);
        return { ...f, passenger, repository, locations, command, create, bookings, notices };
      }

      it('concurrent creates commit one pending booking and one durable invitation, without consuming seats', async () => {
        const f = await creationFixture();
        const outcomes = await Promise.allSettled([f.create(), f.create(), f.create()]);
        expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const bookings = await f.bookings();
        expect(bookings).toHaveLength(1); expect(bookings[0].status).toBe(BookingStatus.PENDING);
        expect(await f.notices()).toBe(1);
        expect((await repo(Trip).findOneByOrFail({ id: f.trip.id })).availableSeats).toBe(4);
      });

      it('an aborted pending creation rolls back the actual subscriber invitation too', async () => {
        const f = await creationFixture();
        const run = f.repository.withBookableTrip.bind(f.repository);
        jest.spyOn(f.repository, 'withBookableTrip').mockImplementation((trip, passenger, seats, work) =>
          run(trip, passenger, seats, async tx => { await work(tx); throw Error('abort before commit'); }));
        await expect(f.create()).rejects.toThrow('abort before commit');
        expect(await f.bookings()).toHaveLength(0); expect(await f.notices()).toBe(0);
      });

      it.each([false, true])('shared selection and seat/outbox changes are atomic (abort=%s)', async abort => {
        const f = await creationFixture(), selectionId = randomUUID();
        await db.query('INSERT INTO booking_creation_selection_test(id) VALUES($1)', [selectionId]);
        const scoped = f.repository.forSelection({
          lockRequest: async manager => { await manager.query('SELECT id FROM booking_creation_selection_test WHERE id=$1 FOR UPDATE', [selectionId]); },
          validate: async (manager, trip) => {
            expect(manager.queryRunner!.isTransactionActive).toBe(true); expect(trip.id).toBe(f.trip.id);
          },
          selected: async (manager, booking) => {
            await manager.query('UPDATE booking_creation_selection_test SET "bookingId"=$2 WHERE id=$1', [selectionId, booking.id]);
            await enqueueTransactionalNotification(manager, { eventKey: `creation-selection:${selectionId}`, userId: f.passenger.id,
              title: 'Synthetic', body: 'Synthetic', data: { type: 'shared_trip_accepted', tripId: f.trip.id } });
            if (abort) throw Error('selection aborted');
          },
        });
        const creating = f.command.execute(f.passenger.id, { tripId: f.trip.id, numberOfSeats: 2 }, scoped);
        if (abort) await expect(creating).rejects.toThrow('selection aborted');
        else expect(await creating).toMatchObject({ status: BookingStatus.ACCEPTED });
        expect(await f.bookings()).toHaveLength(abort ? 0 : 1);
        expect(await f.notices()).toBe(abort ? 0 : 1);
        expect((await repo(Trip).findOneByOrFail({ id: f.trip.id })).availableSeats).toBe(abort ? 4 : 2);
        const rows = await db.query('SELECT "bookingId" FROM booking_creation_selection_test WHERE id=$1', [selectionId]);
        if (abort) expect(rows[0].bookingId).toBeNull(); else expect(rows[0].bookingId).toBe((await f.bookings())[0].id);
      });

      it.each(['seats', 'account'])('rechecks %s changed after preparation before inserting', async type => {
        const f = await creationFixture(), resolve = f.locations.resolve.bind(f.locations);
        jest.spyOn(f.locations, 'resolve').mockImplementation(async (trip, dto) => {
          const prepared = await resolve(trip, dto);
          if (type === 'seats') await repo(Trip).update(trip.id, { availableSeats: 0 });
          else await repo(User).update(f.passenger.id, { isActive: false });
          return prepared;
        });
        if (type === 'seats') await expect(f.create()).rejects.toThrow('places disponibles ont changé');
        else await expect(f.create()).rejects.toMatchObject({ response: { code: 'ACCOUNT_UNAVAILABLE' } });
        expect(f.locations.resolve).toHaveBeenCalledTimes(1);
        expect(await f.bookings()).toHaveLength(0); expect(await f.notices()).toBe(0);
      });

      it('a concurrent subsidy conflict recovers through a savepoint without losing either invitation', async () => {
        const f = await creationFixture(), second = await fixture();
        await setCreationRoute(second.trip.id);
        await db.query(`CREATE UNIQUE INDEX "creation_test_subsidy_once" ON bookings("passengerId")
          WHERE "firstTripSubsidyApplied"=true AND status NOT IN ('cancelled','rejected','expired','no_show','boarding_uncertain')`);
        try {
          let reached = 0, release!: () => void;
          const prepared = new Promise<void>(done => { release = done; });
          jest.spyOn(f.repository, 'hasOtherSubsidyReservation').mockImplementation(async () => {
            if (++reached === 2) release(); await prepared; return false;
          });
          const command = new CreateBookingService(f.repository, f.locations,
            { get: key => key === 'FIRST_TRIP_SUBSIDY_ENABLED' ? 'true' : undefined } as any, {} as any);
          const results = await Promise.all([f.trip.id, second.trip.id].map(tripId => command.execute(f.passenger.id, { tripId, numberOfSeats: 1 })));
          expect(results.filter(booking => booking.firstTripSubsidyApplied)).toHaveLength(1);
          expect(results.map(booking => Number(booking.paymentAmount)).sort((a,b) => a-b)).toEqual([2000, 5000]);
          for (const booking of results) expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=$1', [`booking:${booking.id}:new`]))[0].count).toBe(1);
        } finally { await db.query('DROP INDEX "creation_test_subsidy_once"'); }
      });
    });

    async function priceProposalFixture() {
      const f = await fixture();
      await db.query(`UPDATE bookings SET status='pending', "droppedOff"=false,
        "numberOfSeats"=2, "proposedPricePerSeat"=2000 WHERE id=$1`, [f.booking.id]);
      f.service.applyFirstTripSubsidyPolicy = (BookingsService.prototype as any).applyFirstTripSubsidyPolicy;
      f.service.canReserveFirstTripSubsidy = async () => false;
      f.service.ensurePassengerKycApprovedForTrip = noop;
      return f;
    }

    it('concurrent proposal acceptances commit one fare, two seats and one durable response', async () => {
      const f = await priceProposalFixture();
      await Promise.all([1, 2, 3].map(() => f.service.acceptBooking(f.booking.id, f.driver.id, 2000)));
      const saved = await f.load();
      expect(saved.status).toBe(BookingStatus.ACCEPTED);
      expect(Number(saved.grossPaymentAmount)).toBe(4000);
      expect(Number(saved.paymentAmount)).toBe(4000);
      const trip = await repo(Trip).findOneByOrFail({ id: f.trip.id });
      expect(Number(trip.pricePerSeat)).toBe(5000);
      expect(trip.availableSeats).toBe(2);
      expect(f.service.cacheService.del).toHaveBeenCalledWith(CacheService.getTripsListKey('all'));
      const rows = await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=$1',
        [`booking-response:${saved.id}:accepted`]);
      expect(rows[0].count).toBe(1);
    });

    it('missing consent and capacity failure roll back price, seats and outbox', async () => {
      const f = await priceProposalFixture();
      await expect(f.service.acceptBooking(f.booking.id, f.driver.id)).rejects.toThrow('Ce passager propose');
      await repo(Trip).update(f.trip.id, { totalSeats: 1, availableSeats: 1 });
      await expect(f.service.acceptBooking(f.booking.id, f.driver.id, 2000)).rejects.toThrow('Pas assez');
      expect(f.service.cacheService.del).not.toHaveBeenCalled();
      const saved = await f.load();
      expect(saved.status).toBe(BookingStatus.PENDING);
      expect(Number(saved.grossPaymentAmount)).toBe(5000);
      expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=$1',
        [`booking-response:${saved.id}:accepted`]))[0].count).toBe(0);
    });

    it('serializes two bookings competing for the last seats without overselling', async () => {
      const f = await priceProposalFixture();
      await repo(Booking).update(f.booking.id, { numberOfSeats: 3 });
      const passenger = await repo(User).save({ firstName: 'Synthetic', lastName: 'Competitor' });
      const second = await repo(Booking).save({ tripId: f.trip.id, passengerId: passenger.id,
        numberOfSeats: 3, status: BookingStatus.PENDING, proposedPricePerSeat: 2000,
        grossPaymentAmount: 15000, paymentAmount: 15000, paymentCurrency: 'CDF',
        paymentStatus: BookingPaymentStatus.PENDING, paymentMode: TripPaymentMode.CASH });
      const outcomes = await Promise.allSettled([f.booking.id, second.id].map(id => f.service.acceptBooking(id, f.driver.id, 2000)));
      expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes).toContainEqual({ status: 'rejected', reason: expect.any(BadRequestException) });
      const bookings = await repo(Booking).find({ where: { tripId: f.trip.id, status: BookingStatus.ACCEPTED } });
      expect(bookings.reduce((sum, booking) => sum + booking.numberOfSeats, 0)).toBe(3);
      expect((await repo(Trip).findOneByOrFail({ id: f.trip.id })).availableSeats).toBe(1);
      expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=ANY($1)',
        [[f.booking.id, second.id].map(id => `booking-response:${id}:accepted`)]))[0].count).toBe(1);
    });

    it('rolls back fare, seats and outbox together if the decision transaction aborts', async () => {
      const f = await priceProposalFixture();
      const repository = new TypeOrmBookingDecisionRepository(repo(Booking));
      const command = new ChangeBookingStatusService({
        withLockedBooking: (id, work) => repository.withLockedBooking(id, async tx => {
          const result = await work(tx);
          expect((result as Booking).status).toBe(BookingStatus.ACCEPTED);
          throw new Error('synthetic failure before commit');
        }),
      }, { get: () => undefined } as any);
      await expect(command.execute(f.booking.id, f.driver.id, { status: BookingStatus.ACCEPTED, acceptedPricePerSeat: 2000 }))
        .rejects.toThrow('synthetic failure before commit');
      const booking = await f.load();
      expect(booking.status).toBe(BookingStatus.PENDING);
      expect(Number(booking.grossPaymentAmount)).toBe(5000);
      expect((await repo(Trip).findOneByOrFail({ id: f.trip.id })).availableSeats).toBe(4);
      expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=$1',
        [`booking-response:${booking.id}:accepted`]))[0].count).toBe(0);
    });

    it('acceptance and passenger cancellation share lock order and do not deadlock', async () => {
      const f = await priceProposalFixture();
      const cancellation = new TypeOrmBookingCancellationRepository(repo(Booking));
      const outcomes = await Promise.allSettled([
        f.service.acceptBooking(f.booking.id, f.driver.id, 2000),
        cancellation.cancelBeforePickup(f.booking.id, f.passenger.id),
      ]);
      expect(outcomes[1].status).toBe('fulfilled');
      for (const result of outcomes) {
        if (result.status === 'rejected') expect(result.reason.code).not.toBe('40P01');
      }
      expect((await f.load()).status).toBe(BookingStatus.CANCELLED);
    });

    it('opposing native replies commit one decision and one outbox event', async () => {
      const f = await priceProposalFixture();
      // Set up the native-invitation fixture directly: the ORM deliberately
      // prevents applications from modifying an existing passenger proposal.
      await db.query('UPDATE bookings SET "proposedPricePerSeat"=NULL WHERE id=$1', [f.booking.id]);
      const outcomes = await Promise.allSettled([true, false].map(accept =>
        f.service.respondToInvitation(f.booking.id, f.driver.id, accept)));
      expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(outcomes).toContainEqual({ status: 'rejected', reason: expect.any(BadRequestException) });
      expect([BookingStatus.ACCEPTED, BookingStatus.REJECTED]).toContain((await f.load()).status);
      expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE "eventKey"=ANY($1)',
        [[`booking-response:${f.booking.id}:accepted`, `booking-response:${f.booking.id}:rejected`]]))[0].count).toBe(1);
    });

    it('migration rejects invalid proposals and refuses rollback while offers are pending', async () => {
      const f = await priceProposalFixture();
      await expect(db.query('UPDATE bookings SET "proposedPricePerSeat"=0 WHERE id=$1', [f.booking.id])).rejects.toThrow();
      const runner = db.createQueryRunner();
      try { await expect(new BookingPriceProposal1780000113000().down(runner)).rejects.toThrow('Resolve pending'); }
      finally { await runner.release(); }
      expect((await f.load()).proposedPricePerSeat).toBe(2000);
    });

    it('concurrent initiation sends once, persists one attempt, and releases DB locks before HTTP', async () => {
      const f = await fixture();
      const results = await Promise.all([f.pay(), f.pay(), f.pay()]);
      expect(new Set(results.map((result) => result.payment.id)).size).toBe(1);
      expect(
        await repo(PaymentTransaction).count({
          where: { relatedEntityId: f.booking.id },
        }),
      ).toBe(1);
      expect(f.payments.initiateFlexPayDeposit).toHaveBeenCalledTimes(1);
    });
    it('keeps one booking payment when a second request races with failover', async () => {
      const f = await fixture();
      f.payments.configService.get = key => key === 'PAWAPAY_DEPOSITS_ENABLED' ? 'true' : undefined;
      f.payments.initiateFlexPayDeposit.mockRejectedValue(
        new PaymentGatewayUnavailableError(PaymentProvider.FLEXPAY, 'offline', { retryable: true }),
      );
      const initiateDeposit = jest.fn(async () => ({ accepted: true, status: 'ACCEPTED', raw: {} }));
      f.payments.pawaPayService = { isConfigured: () => true, initiateDeposit };
      const results = await Promise.all([f.pay(), f.pay()]);
      expect(results[0].payment.id).toBe(results[1].payment.id);
      const payment = await repo(PaymentTransaction).findOneByOrFail({ id: results[0].payment.id });
      expect(payment.provider).toBe(PaymentProvider.PAWAPAY);
      expect(payment.status).toBe(PaymentStatus.INITIATED);
      expect(f.payments.initiateFlexPayDeposit).toHaveBeenCalledTimes(1);
      expect(initiateDeposit).toHaveBeenCalledTimes(1);
    });

    it('changing payment method or losing the provider reference cannot send again', async () => {
      const f = await fixture();
      const first = await f.pay();
      await repo(PaymentTransaction).update(first.payment.id, {
        status: PaymentStatus.PENDING,
        orderNumber: null,
      });
      const retry = await f.pay(PaymentMethod.CARD);
      expect(retry.payment.id).toBe(first.payment.id);
      expect(retry.payment.method).toBe(PaymentMethod.MOBILE_MONEY);
      expect(f.payments.initiateFlexPayDeposit).toHaveBeenCalledTimes(1);
    });
    it('allows retry after definitive failure, but an old failure cannot overwrite its success or reverse rewards', async () => {
      const f = await fixture();
      const first = await f.pay();
      const failed = await repo(PaymentTransaction).save({
        ...first.payment,
        status: PaymentStatus.FAILED,
      });
      await f.apply(failed);
      const retry = await f.pay();
      expect(retry.payment.id).not.toBe(first.payment.id);
      const paid = await repo(PaymentTransaction).save({
        ...retry.payment,
        status: PaymentStatus.SUCCEEDED,
        paidAt: new Date(),
      });
      await f.apply(paid);
      await f.apply(failed); // caller deliberately carries an old booking snapshot
      expect(await f.load()).toMatchObject({
        paymentStatus: BookingPaymentStatus.SUCCEEDED,
        paymentTransactionId: paid.id,
      });
      expect(
        f.service.referralsService.reverseBookingReward,
      ).not.toHaveBeenCalled();
      expect((await f.pay()).payment.id).toBe(paid.id);
      expect(f.payments.initiateFlexPayDeposit).toHaveBeenCalledTimes(2);
    });
    it('a stale initiation result cannot downgrade a callback that already succeeded', async () => {
      const f = await fixture();
      f.payments.initiateFlexPayDeposit.mockImplementation(
        async (payment: PaymentTransaction) => {
          const paid = await repo(PaymentTransaction).save({
            ...payment,
            status: PaymentStatus.SUCCEEDED,
            paidAt: new Date(),
          });
          await f.apply(paid);
          return { ...payment, status: PaymentStatus.INITIATED };
        },
      );
      await f.pay();
      expect((await f.load()).paymentStatus).toBe(
        BookingPaymentStatus.SUCCEEDED,
      );
    });
    it('simultaneous failure and success leave the booking paid, without reward reversal', async () => {
      const f = await fixture();
      const { payment } = await f.pay();
      await Promise.all([
        f.apply({
          ...payment,
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
        }),
        f.apply({ ...payment, status: PaymentStatus.FAILED }),
      ]);
      expect((await f.load()).paymentStatus).toBe(
        BookingPaymentStatus.SUCCEEDED,
      );
      expect(
        f.service.referralsService.reverseBookingReward,
      ).not.toHaveBeenCalled();
    });
    it('does not relink a paid booking to a different successful historical attempt', async () => {
      const f = await fixture();
      const first = await f.pay();
      const paid = await repo(PaymentTransaction).save({
        ...first.payment, status: PaymentStatus.SUCCEEDED, paidAt: new Date(),
      });
      await f.apply(paid);
      const other = await repo(PaymentTransaction).save({
        ...paid, id: randomUUID(), reference: randomUUID(), orderNumber: randomUUID(),
      });
      await f.apply(other);
      const [review] = await db.query(
        'SELECT "reviewReason" FROM payment_settlement_jobs WHERE "paymentId" = $1', [other.id],
      );
      expect(review.reviewReason).toBe('BOOKING_PAYMENT_CONFLICT');
      expect((await f.load()).paymentTransactionId).toBe(first.payment.id);
    });

    const arrived = (booking: Booking) => booking.droppedOff;
    it('rechecks after a new passenger commits while completion waits for the creation gate', async () => {
      const f = await fixture();
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      let completion: Promise<unknown> | undefined;
      try {
        await lockTripBookingCreation(runner.manager, f.trip.id);
        completion = completeTripTransaction(
          repo(Trip),
          f.trip.id,
          f.driver.id,
          new Date(),
          arrived,
        ).catch((error) => error);
        await runner.manager.save(Booking, {
          tripId: f.trip.id,
          passengerId: f.passenger.id,
          numberOfSeats: 1,
          status: BookingStatus.ACCEPTED,
          paymentMode: TripPaymentMode.CASH,
        });
        await runner.commitTransaction();
        expect(await completion).toMatchObject({ status: 400 });
        expect(
          (await repo(Trip).findOneByOrFail({ id: f.trip.id })).status,
        ).toBe(TripStatus.ACTIVE);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        await completion;
      }
    });
    it('locks pending bookings too and rechecks an acceptance committed before the trip lock', async () => {
      const f = await fixture();
      const pending = await repo(Booking).save({
        tripId: f.trip.id,
        passengerId: f.passenger.id,
        numberOfSeats: 1,
        status: BookingStatus.PENDING,
      });
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      let completion: Promise<unknown> | undefined;
      try {
        await runner.manager.findOne(Booking, {
          where: { id: pending.id },
          lock: { mode: 'pessimistic_write' },
        });
        completion = completeTripTransaction(
          repo(Trip),
          f.trip.id,
          f.driver.id,
          new Date(),
          arrived,
        ).catch((error) => error);
        await runner.manager.update(Booking, pending.id, {
          status: BookingStatus.ACCEPTED,
        });
        await runner.commitTransaction();
        expect(await completion).toMatchObject({ status: 400 });
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        await completion;
      }
    });
    it('completion wins once; later passenger creation is rejected', async () => {
      const f = await fixture();
      const completed = await Promise.all(
        [1, 2].map(() =>
          completeTripTransaction(
            repo(Trip),
            f.trip.id,
            f.driver.id,
            new Date(),
            arrived,
          ),
        ),
      );
      expect(completed.sort()).toEqual([false, true]);
      await expect(
        withBookableTrip(repo(Trip), f.trip.id, 1, async () => 'unexpected'),
      ).rejects.toMatchObject({ status: 400 });
    });

    async function tokenFixture(paid: boolean, tokenValue = 10) {
      const f = await fixture(tokenValue);
      await repo(Booking).update(f.booking.id, {
        paymentMode: TripPaymentMode.POINTS,
        paymentStatus: paid
          ? BookingPaymentStatus.SUCCEEDED
          : BookingPaymentStatus.PENDING,
      });
      const account = await repo(WalletAccount).save({
        userId: f.passenger.id,
        type: WalletAccountType.POINTS,
        balance: 0,
        currency: 'PTS',
      });
      const debit = await repo(WalletLedgerEntry).save({
        accountId: account.id,
        userId: f.passenger.id,
        accountType: WalletAccountType.POINTS,
        type: WalletLedgerEntryType.BOOKING_PAYMENT,
        amount: -5000 / tokenValue,
        balanceAfter: 0,
        currency: 'PTS',
        relatedEntityType: 'booking',
        relatedEntityId: f.booking.id,
      });
      const recover = () =>
        f.service.capturePointsPaymentForBooking(
          { ...f.booking, paymentMode: TripPaymentMode.POINTS },
          f.trip,
          true,
        );
      return { ...f, account, debit, recover };
    }
    it('never captures tokens from driver-only completion; concurrent passenger payments capture once', async () => {
      const f = await fixture();
      await repo(Booking).update(f.booking.id, {
        paymentMode: TripPaymentMode.POINTS,
        dropoffDetectionMethod: 'manual_driver_confirmation',
        droppedOffConfirmedByPassenger: true, // Legacy driver-written flag is not consent.
      });
      const completed = await repo(Booking).findOneByOrFail({ id: f.booking.id });
      await expect(f.service.capturePointsPaymentForBooking(completed, f.trip)).rejects.toMatchObject({ response: { code: 'PASSENGER_PAYMENT_CONFIRMATION_REQUIRED' } });
      expect(f.service.walletService.payForBookingWithManager).not.toHaveBeenCalled();
      expect((await repo(Booking).findOneByOrFail({ id: f.booking.id })).paymentStatus).toBe(BookingPaymentStatus.PENDING);
      // Only the wallet adapter is simulated. Booking locks, receipt reread,
      // committed status and the unique driver earning use real PostgreSQL.
      f.service.walletService.payForBookingWithManager.mockImplementation(async () => undefined);
      await Promise.all([1, 2].map(() => f.service.capturePointsPaymentForBooking(completed, f.trip, false, f.passenger.id)));
      expect(f.service.walletService.payForBookingWithManager).toHaveBeenCalledTimes(1);
      expect((await repo(Booking).findOneByOrFail({ id: f.booking.id })).paymentStatus).toBe(BookingPaymentStatus.SUCCEEDED);
      expect(await repo(DriverEarning).count({ where: { bookingId: f.booking.id } })).toBe(1);
    });
    it.each([false, true])(
      'repairs a missing earning (already paid=%s) exactly once with no new debit',
      async (paid) => {
        const f = await tokenFixture(paid);
        await Promise.all([f.recover(), f.recover()]);
        expect(
          await repo(DriverEarning).count({
            where: { bookingId: f.booking.id },
          }),
        ).toBe(1);
        expect(
          Number(
            (
              await repo(DriverEarning).findOneByOrFail({
                bookingId: f.booking.id,
              })
            ).netAmount,
          ),
        ).toBe(4750);
        expect(
          await repo(WalletLedgerEntry).count({
            where: { relatedEntityId: f.booking.id },
          }),
        ).toBe(1);
        expect(
          Number(
            (await repo(WalletAccount).findOneByOrFail({ id: f.account.id }))
              .balance,
          ),
        ).toBe(0);
        expect(
          f.service.walletService.payForBookingWithManager,
        ).not.toHaveBeenCalled();
        expect((await f.load()).paymentStatus).toBe(
          BookingPaymentStatus.SUCCEEDED,
        );
      },
    );
    it.each(['missing', 'refunded', 'insufficient', 'not_completed'])(
      'refuses unsafe token recovery: %s',
      async (scenario) => {
        const f = await tokenFixture(false);
        if (scenario === 'missing')
          await repo(WalletLedgerEntry).delete(f.debit.id);
        if (scenario === 'refunded')
          await repo(WalletLedgerEntry).save({
            ...f.debit,
            id: randomUUID(),
            type: WalletLedgerEntryType.BOOKING_REFUND,
            amount: 500,
          });
        if (scenario === 'insufficient')
          await repo(WalletLedgerEntry).update(f.debit.id, { amount: -1 });
        if (scenario === 'not_completed')
          await repo(Booking).update(f.booking.id, {
            status: BookingStatus.ACCEPTED,
          });
        await expect(f.recover()).rejects.toMatchObject({ status: 409 });
        expect(
          await repo(DriverEarning).count({
            where: { bookingId: f.booking.id },
          }),
        ).toBe(0);
        expect((await f.load()).paymentStatus).toBe(
          BookingPaymentStatus.PENDING,
        );
        expect(
          f.service.walletService.payForBookingWithManager,
        ).not.toHaveBeenCalled();
      },
    );
    it('keeps a historical 100 CDF quote instead of repricing the debit at 10 CDF', async () => {
      const f = await tokenFixture(true, 100);
      await f.recover();
      expect(
        Number(
          (await repo(WalletLedgerEntry).findOneByOrFail({ id: f.debit.id }))
            .amount,
        ),
      ).toBe(-50);
      expect(
        Number(
          (
            await repo(DriverEarning).findOneByOrFail({
              bookingId: f.booking.id,
            })
          ).netAmount,
        ),
      ).toBe(4750);
      expect(
        f.service.walletService.payForBookingWithManager,
      ).not.toHaveBeenCalled();
    });
    it('rolls back the paid flag if earning persistence fails', async () => {
      const f = await tokenFixture(false);
      f.service.driverSettlementsService.recordCompletedBookingEarningWithManager =
        jest.fn().mockRejectedValue(new Error('simulated ledger outage'));
      await expect(f.recover()).rejects.toThrow('simulated ledger outage');
      expect((await f.load()).paymentStatus).toBe(BookingPaymentStatus.PENDING);
      expect(
        await repo(DriverEarning).count({ where: { bookingId: f.booking.id } }),
      ).toBe(0);
    });
  },
);
