import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { Booking, BookingStatus } from './entities/booking.entity';
import { Trip } from '../trips/entities/trip.entity';
import { TypeOrmBookingCancellationRepository } from './repositories/typeorm-booking-cancellation.repository';
import { TypeOrmAutomaticRideProgressRepository } from './repositories/typeorm-automatic-ride-progress.repository';
import { AutomaticDropoffService } from './progression/automatic-dropoff.service';
import { TypeOrmAutomaticBoardingRepository } from './repositories/typeorm-automatic-boarding.repository';
import { TypeOrmAutomaticTripCompletionRepository } from './repositories/typeorm-automatic-trip-completion.repository';
import { TypeOrmRideAwarenessRepository } from './repositories/typeorm-ride-awareness.repository';
import { rideDeclarationsFixture } from '../../test/ride-declarations-fixture';
import { TypeOrmRideDeclarationRepository } from '../ride-declarations/repositories/typeorm-ride-declaration.repository';
import { TypeOrmRideEffectsRepository } from '../ride-declarations/repositories/typeorm-ride-effects.repository';
import { UniqueFlexPayOrder1780000142000 } from '../database/migrations/1780000142000-UniqueFlexPayOrder';
import {
  assertNoSubsidyPayoutHold,
  hasSubsidyPayoutHold,
  WITHDRAWABLE_EARNINGS_SUM_SQL,
} from '../driver-settlements/subsidy-payout-guard';
import { BookingResponseInterceptor } from './booking-response.interceptor';
import { persistDriverLocation, persistPassengerLocation } from '../tracking/persist-tracking-location';

// Explicit local disposable cluster; no .env, production URL, external payment or notification.
const bin = process.env.SECURITY_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'booking/payment security on PostgreSQL',
  () => {
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    const tripId = randomUUID(),
      bookingId = randomUUID(),
      passengerId = randomUUID(),
      driverId = randomUUID();
    const nullableTime = { type: 'timestamptz' as const, nullable: true };
    const boolean = { type: Boolean, default: false };
    const geo = {
      type: 'geography' as const,
      spatialFeatureType: 'Point' as const,
      srid: 4326,
      nullable: true,
    };
    beforeAll(async () => {
      const base = await cluster.start();
      await base.query('CREATE EXTENSION IF NOT EXISTS postgis');
      db = await new DataSource({
        ...base.options,
        synchronize: true,
        entities: [
          new EntitySchema({
            name: 'Trip',
            target: Trip,
            tableName: 'trips',
            columns: {
              id: { type: 'uuid', primary: true },
              driverId: { type: 'uuid' },
              totalSeats: { type: Number, default: 4 },
              availableSeats: { type: Number, default: 3 },
              tripRequestId: { type: String, nullable: true },
              status: { type: String },
              departureDate: nullableTime,
              startedAt: nullableTime,
              completedAt: nullableTime,
              destinationReachedAt: nullableTime,
              destinationApproachNotifiedAt: nullableTime,
              currentLocation: geo,
              arrivalPoint: geo,
              lastLocationUpdateAt: nullableTime,
              updatedAt: nullableTime,
            },
          }),
          new EntitySchema<Booking>({
            name: 'Booking',
            target: Booking,
            tableName: 'bookings',
            columns: {
              id: { type: 'uuid', primary: true },
              tripId: { type: 'uuid' },
              passengerId: { type: 'uuid' },
              status: { type: String },
              numberOfSeats: { type: Number, default: 1 },
              isGuestRide: boolean,
              guestPassenger: { type: 'jsonb', nullable: true },
              pickedUp: boolean,
              droppedOff: boolean,
              pickedUpConfirmedByPassenger: boolean,
              droppedOffConfirmedByPassenger: boolean,
              pickedUpAt: nullableTime,
              droppedOffAt: nullableTime,
              passengerDestinationApproachNotifiedAt: nullableTime,
              pickedUpConfirmedAt: nullableTime,
              droppedOffConfirmedAt: nullableTime,
              cancelledAt: nullableTime,
              driverPickupArrivedAt: nullableTime,
              rejectionReason: { type: String, nullable: true },
              noShowDetectedAt: nullableTime,
              noShowReason: { type: String, nullable: true },
              boardingUncertainDetectedAt: nullableTime,
              boardingUncertainReason: { type: String, nullable: true },
              pickupDetectionMethod: { type: String, nullable: true },
              dropoffDetectionMethod: { type: String, nullable: true },
              passengerCurrentLocation: geo,
              passengerDestinationPoint: geo,
              destinationProximityNotified: boolean,
              passengerLastLocationUpdateAt: nullableTime,
              updatedAt: nullableTime,
              rideDeclarations: {
                type: 'jsonb',
                select: false,
                default: () => "'{}'::jsonb",
              },
              rideEffectsPending: {
                type: 'jsonb',
                select: false,
                default: () => "'[]'::jsonb",
              },
              rideEffectsVersion: { type: Number, select: false, default: 0 },
              rideEffectsRetryAt: nullableTime,
              paymentStatus: { type: String, default: 'pending' },
              firstTripSubsidyApplied: boolean,
              paymentCurrency: { type: String, nullable: true },
              zwangaSubsidyAmount: { type: 'numeric', nullable: true },
            },
            relations: {
              trip: {
                type: 'many-to-one',
                target: 'Trip',
                joinColumn: { name: 'tripId' },
              },
            },
          }),
        ],
      }).initialize();
      await db.query(`CREATE TABLE payment_transactions (id uuid PRIMARY KEY, provider text, "orderNumber" text);
      CREATE TABLE driver_earnings (id uuid PRIMARY KEY,"driverId" uuid,"bookingId" uuid,status text,currency text,
        "netAmount" numeric DEFAULT 6000000,"assetRepaymentAmount" numeric DEFAULT 0,
        "proRepaymentAmount" numeric DEFAULT 0,"proCreditPending" boolean DEFAULT false)`);
      await db.query(`CREATE TABLE trip_requests (
        "tripId" text, "passengerId" uuid, "selectedDriverId" text, status text,
        "guestPassenger" jsonb, "isGuestRide" boolean, "deletedAt" timestamptz, "createdAt" timestamptz
      )`);
      await db.query('CREATE TABLE ride_progress_jobs ("tripId" uuid PRIMARY KEY, version integer NOT NULL DEFAULT 1)');
    }, 90000);
    afterAll(async () => {
      if (db?.isInitialized) await db.destroy();
      await cluster.stop();
    });
    beforeEach(async () => {
      await db.query(
        'TRUNCATE ride_progress_jobs, driver_earnings, payment_transactions, bookings, trips CASCADE',
      );
      await db.getRepository(Trip).save({
        id: tripId,
        driverId,
        tripRequestId: randomUUID(),
        status: 'ongoing',
        startedAt: new Date(),
        departureDate: new Date(),
        currentLocation: { type: 'Point', coordinates: [15.3, -4.3] },
        arrivalPoint: { type: 'Point', coordinates: [15.3, -4.3] },
        lastLocationUpdateAt: new Date(),
      } as Trip);
      await db.getRepository(Booking).save({
        id: bookingId,
        tripId,
        passengerId,
        status: BookingStatus.ACCEPTED,
        passengerCurrentLocation: { type: 'Point', coordinates: [15.3, -4.3] },
        passengerLastLocationUpdateAt: new Date(),
      } as Booking);
    });
    it('claims each proximity/approach alert once across concurrent evaluators without completing the booking', async () => {
      const repository = new TypeOrmRideAwarenessRepository(db.getRepository(Booking));
      const at = new Date();
      const proximity = await Promise.all(Array.from({ length: 4 }, () => repository.claimDestinationProximity(bookingId)));
      const approach = await Promise.all(Array.from({ length: 4 }, () => repository.claimDestinationApproach(bookingId, at)));
      expect(proximity.filter(Boolean)).toHaveLength(1);
      expect(approach.filter(Boolean)).toHaveLength(1);
      const saved = await db.getRepository(Booking).findOneByOrFail({ id: bookingId });
      expect(saved.destinationProximityNotified).toBe(true);
      expect(saved.passengerDestinationApproachNotifiedAt).toEqual(at);
      expect(saved.status).toBe(BookingStatus.ACCEPTED);
      expect(saved.pickedUp).toBe(false);
      expect(saved.droppedOff).toBe(false);
      expect(saved.paymentStatus).toBe('pending');
    });
    it('retains PostGIS distance and refuses alert claims for cancelled bookings', async () => {
      const repository = new TypeOrmRideAwarenessRepository(db.getRepository(Booking));
      expect(await repository.distanceToDestination(bookingId)).toBeNull();
      await db.getRepository(Booking).update(bookingId, {
        passengerCurrentLocation: { type: 'Point', coordinates: [15.3, -4.3] },
        passengerDestinationPoint: { type: 'Point', coordinates: [15.3, -4.3] },
        status: BookingStatus.CANCELLED,
      });
      expect(Number(await repository.distanceToDestination(bookingId))).toBe(0);
      expect(await repository.claimDestinationProximity(bookingId)).toBe(false);
      expect(await repository.claimDestinationApproach(bookingId, new Date())).toBe(false);
      expect(await repository.findPassengerBooking(bookingId, randomUUID())).toBeNull();
      expect(await repository.findPassengerBooking(bookingId, passengerId)).toMatchObject({ id: bookingId, passengerId });
    });
    const cancel = () =>
      new TypeOrmBookingCancellationRepository(
        db.getRepository(Booking),
      ).cancelBeforePickup(bookingId, passengerId);
    const declarations = () =>
      rideDeclarationsFixture(db, {
        invalidateManualRideCaches: async () => undefined,
      } as any);
    const pickup = () =>
      declarations().declare(bookingId, driverId, {
        eventId: randomUUID(),
        actorUserId: driverId,
        stage: 'pickup',
        decision: 'confirm',
        occurredAt: new Date().toISOString(),
      });

    const automaticDropoff = () =>
      new AutomaticDropoffService(
        new TypeOrmAutomaticRideProgressRepository(
          db.getRepository(Booking),
          db,
        ),
        {} as any,
      );
    const boardingRepository = () =>
      new TypeOrmAutomaticBoardingRepository(
        db.getRepository(Booking),
        {} as any,
      );
    const automaticPickup = async () =>
      boardingRepository().confirmPickup(await db.getRepository(Booking).findOneByOrFail({ id: bookingId }), {
        status: BookingStatus.ACCEPTED,
        pickedUp: true,
        pickedUpAt: new Date(),
        pickupDetectionMethod: 'automatic_shared_movement',
        rejectionReason: null,
      });
    const absence = (recordedAt: Date | null = null) =>
      boardingRepository().markAbsence(bookingId, recordedAt, {
        status: BookingStatus.NO_SHOW,
        rejectionReason: 'test no-show',
        noShowDetectedAt: new Date(),
      });

    it('does not reboard a no-show whose seat was rebooked', async () => {
      await db.getRepository(Trip).update(tripId, { totalSeats: 1, availableSeats: 0 });
      await db.getRepository(Booking).update(bookingId, { status: BookingStatus.NO_SHOW });
      await db.getRepository(Booking).save({
        id: randomUUID(), tripId, passengerId: randomUUID(), status: BookingStatus.ACCEPTED,
      });
      expect(await automaticPickup()).toBe(false);
      expect((await db.getRepository(Trip).findOneByOrFail({ id: tripId })).availableSeats).toBe(0);
    });

    it('ignores a pickup after the trip was cancelled', async () => {
      await db.getRepository(Trip).update(tripId, { status: 'cancelled' as any });
      expect(await automaticPickup()).toBe(false);
    });

    it('two GPS pickups commit once and absence cannot overwrite the winner', async () => {
      expect(
        (await Promise.all([automaticPickup(), automaticPickup()])).filter(
          Boolean,
        ),
      ).toHaveLength(1);
      expect(await absence()).toBe(false);
      expect(
        await db.getRepository(Booking).findOneByOrFail({ id: bookingId }),
      ).toMatchObject({ status: BookingStatus.ACCEPTED, pickedUp: true });
    });

    it('a partial manual pickup receipt blocks automatic absence even while pickedUp is false', async () => {
      await db.getRepository(Trip).update(tripId, { tripRequestId: null });
      await declarations().declare(bookingId, passengerId, {
        eventId: randomUUID(),
        actorUserId: passengerId,
        stage: 'pickup',
        decision: 'confirm',
        occurredAt: new Date().toISOString(),
      });
      expect(
        (await db.getRepository(Booking).findOneByOrFail({ id: bookingId }))
          .pickedUp,
      ).toBe(false);
      expect(await absence()).toBe(false);
    });

    it.each(['pickup', 'dropoff'])(
      'a persisted %s dispute blocks an old automatic pickup',
      async (stage) => {
        await db.query(
          'UPDATE bookings SET "rideDeclarations"=$2::jsonb WHERE id=$1',
          [
            bookingId,
            JSON.stringify({ [stage]: { passenger: { decision: 'reject' } } }),
          ],
        );
        expect(await automaticPickup()).toBe(false);
        expect(await absence()).toBe(false);
      },
    );

    it('new passenger coordinates invalidate both null and dated absence observations', async () => {
      const old = new Date(Date.now() - 5000),
        fresh = new Date();
      await db
        .getRepository(Booking)
        .update(bookingId, { passengerLastLocationUpdateAt: fresh });
      expect(await absence()).toBe(false);
      expect(await absence(old)).toBe(false);
      expect(await absence(fresh)).toBe(true);
      // Late boarding remains recoverable; a no-show is not a permanent rejection.
      expect(await automaticPickup()).toBe(true);
    });

    it('published trip completion is conditional and cannot revive a cancelled trip', async () => {
      await db.getRepository(Trip).update(tripId, { tripRequestId: null });
      const repository = new TypeOrmAutomaticTripCompletionRepository(
        db.getRepository(Booking),
        db.getRepository(Trip),
      );
      const complete = () =>
        repository.completePublishedTrip(tripId, { completedAt: new Date() });
      expect(
        (await Promise.all([complete(), complete()])).filter(Boolean),
      ).toHaveLength(1);
      await db
        .getRepository(Trip)
        .update(tripId, { status: 'cancelled' as any });
      expect(await complete()).toBe(false);
    });
    const snapshot = () =>
      db.getRepository(Booking).findOneOrFail({
        where: { id: bookingId },
        relations: ['trip'],
      });

    it.each([null, { type: 'Point' as const, coordinates: [15.32, -4.33] }])(
      'a changed destination rejects an old GPS snapshot (%j) without settlement, but accepts fresh evidence',
      async (previousDestination) => {
        await pickup();
        const bookings = db.getRepository(Booking);
        await bookings.update(bookingId, { passengerDestinationPoint: previousDestination });
        const stale = await snapshot();
        await bookings.update(bookingId, {
          passengerDestinationPoint: { type: 'Point', coordinates: [15.34, -4.35] },
        });
        const effects = jest.fn(async (booking: Booking) => booking);

        expect(await automaticDropoff().completeAutomaticDropoff(
          stale, new Date(), 'automatic_trip_destination', effects,
        )).toBeNull();
        expect(effects).not.toHaveBeenCalled();
        expect(await snapshot()).toMatchObject({ status: BookingStatus.ACCEPTED, droppedOff: false });

        await bookings.update(bookingId, {
          passengerCurrentLocation: { type: 'Point', coordinates: [15.34, -4.35] },
          passengerLastLocationUpdateAt: new Date(),
        });
        expect(await automaticDropoff().completeAutomaticDropoff(
          await snapshot(), new Date(), 'automatic_driver_destination', effects,
        )).toMatchObject({ type: 'dropoff_confirmed' });
        expect(effects).toHaveBeenCalledTimes(1);
      },
    );

    it('concurrent GPS replicas complete once and run the follow-up after releasing the row lock', async () => {
      await pickup();
      const first = await snapshot();
      const second = await snapshot();
      const followup = jest.fn(async (booking: Booking) => {
        // A separate connection can immediately lock the row: no settlement under the UPDATE lock.
        await db.transaction(async (manager) => {
          const [row] = await manager.query(
            'SELECT status FROM bookings WHERE id=$1 FOR UPDATE NOWAIT',
            [bookingId],
          );
          expect(row.status).toBe(BookingStatus.COMPLETED);
        });
        return booking;
      });
      const results = await Promise.all(
        [first, second].map((booking) =>
          automaticDropoff().completeAutomaticDropoff(
            booking,
            new Date(),
            'automatic_driver_destination',
            followup,
          ),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(followup).toHaveBeenCalledTimes(1);
      expect(await snapshot()).toMatchObject({
        status: BookingStatus.COMPLETED,
        droppedOff: true,
        dropoffDetectionMethod: 'automatic_driver_destination',
      });
    });

    it('rechecks passenger location after the evaluator snapshot, without settlement', async () => {
      await pickup();
      const stale = await snapshot();
      await db.getRepository(Booking).update(bookingId, {
        passengerCurrentLocation: { type: 'Point', coordinates: [15.4, -4.4] },
      });
      const followup = jest.fn(async (booking: Booking) => booking);
      expect(await automaticDropoff().completeAutomaticDropoff(stale, new Date(), 'automatic_trip_destination', followup)).toBeNull();
      expect(followup).not.toHaveBeenCalled();
      expect((await snapshot()).status).toBe(BookingStatus.ACCEPTED);
    });

    it('filters teleports, replayed and future GPS packets atomically before enqueueing progress', async () => {
      const at = new Date();
      await db.getRepository(Trip).update(tripId, { lastLocationUpdateAt: new Date(at.getTime() - 10_000) });
      const position = { tripId, ownerId: driverId, longitude: 15.3001, latitude: -4.3, observedAt: at };
      expect(await persistDriverLocation(db, position)).toBe(true);
      expect(await persistDriverLocation(db, position)).toBe(false);
      expect(await persistDriverLocation(db, { ...position, longitude: 15.4, observedAt: new Date(at.getTime() + 1000) })).toBe(false);
      expect(await persistDriverLocation(db, { ...position, observedAt: new Date(at.getTime() + 60_000) })).toBe(false);
      expect(await persistDriverLocation(db, { ...position, observedAt: new Date(at.getTime() - 120_000) })).toBe(false);
      expect(await db.query('SELECT version FROM ride_progress_jobs WHERE "tripId"=$1', [tripId])).toEqual([{ version: 1 }]);
      const stored = await db.getRepository(Trip).findOneByOrFail({ id: tripId });
      expect(stored.currentLocation!.coordinates[0]).toBeCloseTo(15.3001);
      expect(await persistPassengerLocation(db, { ...position, bookingId, ownerId: passengerId, longitude: 15.5, observedAt: new Date(at.getTime() + 1000) })).toBe(false);
    });

    it('a committed manual dispute blocks a GPS confirmation made from an older snapshot', async () => {
      await pickup();
      const beforeDispute = await snapshot();
      await declarations().declare(bookingId, passengerId, {
        eventId: randomUUID(),
        actorUserId: passengerId,
        stage: 'dropoff',
        decision: 'reject',
        occurredAt: new Date().toISOString(),
      });
      const followup = jest.fn(async (booking: Booking) => booking);
      expect(
        await automaticDropoff().completeAutomaticDropoff(
          beforeDispute,
          new Date(),
          'automatic_driver_destination',
          followup,
        ),
      ).toBeNull();
      expect(followup).not.toHaveBeenCalled();
      expect(await snapshot()).toMatchObject({
        status: BookingStatus.ACCEPTED,
        droppedOff: false,
      });
      const [row] = await db.query(
        'SELECT "rideDeclarations" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row.rideDeclarations.dropoff.passenger.decision).toBe('reject');
    });

    it('a committed cancellation cannot be overwritten by an older automatic completion', async () => {
      const beforeCancellation = await snapshot();
      await cancel();
      const followup = jest.fn(async (booking: Booking) => booking);
      expect(
        await automaticDropoff().completeAutomaticDropoff(
          beforeCancellation,
          new Date(),
          'automatic_driver_destination',
          followup,
        ),
      ).toBeNull();
      expect(followup).not.toHaveBeenCalled();
      expect(await snapshot()).toMatchObject({
        status: BookingStatus.CANCELLED,
        droppedOff: false,
      });
    });

    it('manual driver arrival and GPS completion cannot both schedule their arrival effects', async () => {
      await pickup();
      const automaticSnapshot = await snapshot();
      const followup = jest.fn(async (booking: Booking) => booking);
      await Promise.all([
        automaticDropoff().completeAutomaticDropoff(
          automaticSnapshot,
          new Date(),
          'automatic_driver_destination',
          followup,
        ),
        declarations().declare(bookingId, driverId, {
          eventId: randomUUID(),
          actorUserId: driverId,
          stage: 'dropoff',
          decision: 'confirm',
          occurredAt: new Date().toISOString(),
        }),
      ]);
      const [row] = await db.query(
        'SELECT "droppedOff", status, "rideEffectsPending" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row).toMatchObject({
        droppedOff: true,
        status: BookingStatus.COMPLETED,
      });
      expect(
        followup.mock.calls.length +
          Number(row.rideEffectsPending.includes('dropoff')),
      ).toBe(1);
    });

    it('a failed GPS write leaves progression unchanged and cannot trigger settlement', async () => {
      await pickup();
      const before = await snapshot();
      const followup = jest.fn(async (booking: Booking) => booking);
      // Constraint belongs only to this disposable schema, never the application DB.
      await db.query(
        "ALTER TABLE bookings ADD CONSTRAINT reject_test_arrival CHECK (status <> 'completed')",
      );
      try {
        await expect(
          automaticDropoff().completeAutomaticDropoff(
            before,
            new Date(),
            'automatic_driver_destination',
            followup,
          ),
        ).rejects.toThrow();
        expect(followup).not.toHaveBeenCalled();
        expect(await snapshot()).toMatchObject({
          status: BookingStatus.ACCEPTED,
          droppedOff: false,
          droppedOffAt: null,
        });
      } finally {
        await db.query(
          'ALTER TABLE bookings DROP CONSTRAINT reject_test_arrival',
        );
      }
    });

    it('refuses cancellation after a real driver pickup declaration', async () => {
      await pickup();
      await expect(cancel()).rejects.toMatchObject({
        response: { code: 'BOOKING_ALREADY_BOARDED' },
      });
      expect(
        (await db.getRepository(Booking).findOneByOrFail({ id: bookingId }))
          .status,
      ).toBe('accepted');
    });
    it('refuses pickup after a committed cancellation and does not cancel twice', async () => {
      await cancel();
      await expect(pickup()).rejects.toThrow();
      await expect(cancel()).rejects.toThrow();
    });
    it('allows only one outcome when pickup and cancellation compete', async () => {
      const results = await Promise.allSettled([pickup(), cancel()]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const b = await db
        .getRepository(Booking)
        .findOneByOrFail({ id: bookingId });
      expect(b.status === 'cancelled' && b.pickedUp).toBe(false);
    });
    it('concurrent driver confirmations commit one pickup and one durable follow-up', async () => {
      await Promise.all([pickup(), pickup()]);
      const [row] = await db.query(
        'SELECT "pickedUp", "rideEffectsVersion", "rideEffectsPending" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row).toEqual({
        pickedUp: true,
        rideEffectsVersion: 1,
        rideEffectsPending: ['pickup'],
      });
    });
    it('concurrent published-trip declarations preserve both receipts and apply pickup once', async () => {
      await db.getRepository(Trip).update(tripId, { tripRequestId: null });
      await Promise.all([
        pickup(),
        declarations().declare(bookingId, passengerId, {
          eventId: randomUUID(),
          actorUserId: passengerId,
          stage: 'pickup',
          decision: 'confirm',
          occurredAt: new Date().toISOString(),
        }),
      ]);
      const [row] = await db.query(
        'SELECT "pickedUp", "pickupDetectionMethod", "rideDeclarations", "rideEffectsVersion", "rideEffectsPending" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row).toMatchObject({
        pickedUp: true,
        pickupDetectionMethod: 'manual_dual_confirmation',
        rideEffectsVersion: 2,
        rideEffectsPending: ['pickup'],
        rideDeclarations: {
          pickup: {
            driver: { decision: 'confirm' },
            passenger: { decision: 'confirm' },
          },
        },
      });
    });
    it('rolls back a declaration and its durable marker together on a transaction failure', async () => {
      const repository = new TypeOrmRideDeclarationRepository(db);
      await expect(
        repository.withLockedBooking(bookingId, tripId, async (tx) => {
          await tx.persist(
            { rideDeclarations: {}, pickedUp: true, pickedUpAt: new Date() },
            'pickup',
          );
          throw new Error('synthetic failure after write');
        }),
      ).rejects.toThrow('synthetic failure after write');
      const [row] = await db.query(
        'SELECT "pickedUp", "pickedUpAt", "rideEffectsVersion", "rideEffectsPending", "rideEffectsRetryAt" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row).toEqual({
        pickedUp: false,
        pickedUpAt: null,
        rideEffectsVersion: 0,
        rideEffectsPending: [],
        rideEffectsRetryAt: null,
      });
    });
    it('a new arrival retains the active worker lease and cannot be cleared by an older version', async () => {
      await pickup();
      const repository = new TypeOrmRideEffectsRepository(db);
      const lease = new Date(Date.now() + 120_000);
      expect(
        (await repository.findDue(new Date())).map((row) => row.id),
      ).toContain(bookingId);
      expect(await repository.claim(bookingId, new Date(), lease)).toBe(true);
      const claim = await repository.readClaim(bookingId, lease);
      expect(claim?.rideEffectsVersion).toBe(1);
      await declarations().declare(bookingId, driverId, {
        eventId: randomUUID(),
        actorUserId: driverId,
        stage: 'dropoff',
        decision: 'confirm',
        occurredAt: new Date().toISOString(),
      });
      const [row] = await db.query(
        'SELECT "rideEffectsVersion", "rideEffectsPending", "rideEffectsRetryAt" FROM bookings WHERE id=$1',
        [bookingId],
      );
      expect(row).toEqual({
        rideEffectsVersion: 2,
        rideEffectsPending: ['pickup', 'dropoff'],
        rideEffectsRetryAt: lease,
      });
      expect(
        await repository.acknowledge(
          bookingId,
          claim!.rideEffectsVersion,
          lease,
        ),
      ).toBe(false);
      await repository.reschedule(bookingId, lease);
      expect(
        (await repository.findDue(new Date())).map((row) => row.id),
      ).toContain(bookingId);
      const nextLease = new Date(Date.now() + 125_000);
      expect(await repository.claim(bookingId, new Date(), nextLease)).toBe(
        true,
      );
      const latest = await repository.readClaim(bookingId, nextLease);
      expect(latest?.rideEffectsPending).toEqual(['pickup', 'dropoff']);
      expect(
        await repository.acknowledge(
          bookingId,
          latest!.rideEffectsVersion,
          nextLease,
        ),
      ).toBe(true);
      expect(await repository.findDue(new Date())).toEqual([]);
    });
    it('concurrent repairers claim once and an expired owner cannot clear a replacement lease', async () => {
      await pickup();
      const repository = new TypeOrmRideEffectsRepository(db);
      const firstLease = new Date(Date.now() + 120_000),
        otherLease = new Date(Date.now() + 121_000);
      const claims = await Promise.all([
        repository.claim(bookingId, new Date(), firstLease),
        repository.claim(bookingId, new Date(), otherLease),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const winnerLease = claims[0] ? firstLease : otherLease;
      const claim = await repository.readClaim(bookingId, winnerLease);
      await db
        .getRepository(Booking)
        .update(bookingId, { rideEffectsRetryAt: new Date(0) });
      const replacementLease = new Date(Date.now() + 130_000);
      expect(
        await repository.claim(bookingId, new Date(), replacementLease),
      ).toBe(true);
      expect(await repository.readClaim(bookingId, winnerLease)).toBeNull();
      expect(
        await repository.acknowledge(
          bookingId,
          claim!.rideEffectsVersion,
          winnerLease,
        ),
      ).toBe(false);
      await repository.reschedule(bookingId, winnerLease);
      expect(
        await repository.readClaim(bookingId, replacementLease),
      ).toMatchObject({
        id: bookingId,
        rideEffectsPending: ['pickup'],
      });
    });
    it('commits only one of two competing cancellations through the repository', async () => {
      const results = await Promise.allSettled([cancel(), cancel()]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const booking = await db
        .getRepository(Booking)
        .findOneByOrFail({ id: bookingId });
      expect(booking.status).toBe(BookingStatus.CANCELLED);
      expect(booking.cancelledAt).toBeInstanceOf(Date);
    });
    it('rolls back the decision and timestamp if the SQL write fails', async () => {
      // Disposable test schema only: force the last write to fail after the locks.
      await db.query(
        "ALTER TABLE bookings ADD CONSTRAINT test_reject_cancel CHECK (status <> 'cancelled')",
      );
      try {
        await expect(cancel()).rejects.toMatchObject({ code: '23514' });
        const booking = await db
          .getRepository(Booking)
          .findOneByOrFail({ id: bookingId });
        expect(booking.status).toBe(BookingStatus.ACCEPTED);
        expect(booking.cancelledAt).toBeNull();
      } finally {
        await db.query(
          'ALTER TABLE bookings DROP CONSTRAINT test_reject_cancel',
        );
      }
    });
    it('reads fresh permissions and geometry when sanitizing a cached HTTP response', async () => {
      await db.query(
        `UPDATE trips SET "currentLocation"=ST_SetSRID(ST_Point(15.3,-4.3),4326),"lastLocationUpdateAt"=now() WHERE id=$1`,
        [tripId],
      );
      const raw: any = {
        ...(await db.getRepository(Booking).findOneByOrFail({ id: bookingId })),
        trip: {
          driver: {
            id: driverId,
            fcmToken: 'private-push',
            phone: 'private-phone',
          },
        },
      };
      const presenter = new BookingResponseInterceptor(
        db.getRepository(Booking),
      );
      const live: any = await presenter.present(raw, passengerId);
      expect(live.trip.currentLocation.coordinates).toEqual([15.3, -4.3]);
      await db.query("UPDATE bookings SET status='cancelled' WHERE id=$1", [
        bookingId,
      ]);
      const cancelled: any = await presenter.present(raw, passengerId);
      expect(cancelled.trip.currentLocation).toBeNull();
      expect(JSON.stringify(cancelled)).not.toContain('private-phone');
      expect(JSON.stringify(cancelled)).not.toContain('private-push');
    });
    it('holds legacy over-cap earnings for all withdrawal paths without changing the booking', async () => {
      await db.query(
        `UPDATE bookings SET "firstTripSubsidyApplied"=true,"paymentCurrency"='CDF',"zwangaSubsidyAmount"=6000000 WHERE id=$1`,
        [bookingId],
      );
      await db.query(
        `INSERT INTO driver_earnings (id,"driverId","bookingId",status,currency) VALUES ($1,$2,$3,'available','CDF')`,
        [randomUUID(), driverId, bookingId],
      );
      await expect(
        assertNoSubsidyPayoutHold(db.manager, driverId),
      ).rejects.toMatchObject({
        response: { code: 'SUBSIDY_PAYOUT_REVIEW_REQUIRED' },
      });
      // The same-statement guard also excludes earnings created AFTER an
      // earlier hold check, without relying on a second application-level read.
      const sum = () =>
        db.query<{ sum: string }[]>(
          `SELECT ${WITHDRAWABLE_EARNINGS_SUM_SQL} AS sum FROM driver_earnings earning WHERE earning."driverId"=$1`,
          [driverId],
        );
      expect(Number((await sum())[0].sum)).toBe(0);
      expect(
        Number(
          (
            await db.query(
              'SELECT "zwangaSubsidyAmount" FROM bookings WHERE id=$1',
              [bookingId],
            )
          )[0].zwangaSubsidyAmount,
        ),
      ).toBe(6000000);
      await db.query(
        'UPDATE bookings SET "zwangaSubsidyAmount"=7500 WHERE id=$1',
        [bookingId],
      );
      expect(await hasSubsidyPayoutHold(db.manager, driverId)).toBe(false);
      await db.query(
        'UPDATE driver_earnings SET "netAmount"=7500 WHERE "bookingId"=$1',
        [bookingId],
      );
      expect(Number((await sum())[0].sum)).toBe(7500);
      await db.query(
        `UPDATE bookings SET "paymentCurrency"='USD' WHERE id=$1`,
        [bookingId],
      );
      expect(await hasSubsidyPayoutHold(db.manager, driverId)).toBe(true);
    });
    it('refuses an order-index migration with duplicates, without deleting financial history', async () => {
      const runner = db.createQueryRunner();
      await runner.connect();
      try {
        await db.query('DROP INDEX IF EXISTS "UQ_flexpay_provider_order"');
        await db.query(
          `INSERT INTO payment_transactions VALUES ($1,'flexpay','duplicate'),($2,'flexpay','duplicate')`,
          [randomUUID(), randomUUID()],
        );
        await expect(
          new UniqueFlexPayOrder1780000142000().up(runner),
        ).rejects.toThrow('FLEXPAY_DUPLICATE_ORDERS');
        expect(
          Number(
            (await db.query('SELECT count(*) FROM payment_transactions'))[0]
              .count,
          ),
        ).toBe(2);
      } finally {
        await runner.release();
      }
    });
    it('permits only one simultaneous binding of a FlexPay provider order', async () => {
      const runner = db.createQueryRunner();
      await runner.connect();
      try {
        await new UniqueFlexPayOrder1780000142000().up(runner);
      } finally {
        await runner.release();
      }
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          db.query(
            `INSERT INTO payment_transactions VALUES ($1,'flexpay','same-order')`,
            [randomUUID()],
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failed = results.find(
        (r) => r.status === 'rejected',
      ) as PromiseRejectedResult;
      expect(failed.reason.code).toBe('23505');
      await db.query(
        `INSERT INTO payment_transactions VALUES ($1,'pawapay','same-order'),($2,'flexpay',null),($3,'flexpay',null)`,
        [randomUUID(), randomUUID(), randomUUID()],
      );
    });
  },
);
