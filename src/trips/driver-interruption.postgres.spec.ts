import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { DriverInterruptionLocationEvidence1780000166000 as EvidenceMigration } from '../database/migrations/1780000166000-DriverInterruptionLocationEvidence';
import { User } from '../users/entities/user.entity';
import {
  Booking,
  BookingPaymentStatus,
  BookingStatus,
} from '../bookings/entities/booking.entity';
import { BookingsService } from '../bookings/bookings.service';
import { Trip, TripStatus } from './entities/trip.entity';
import { TripsService } from './trips.service';
import { DriverInterruptionWorkflow } from './driver-interruption.workflow';
import {
  DriverTripInterruptionRequest as Interruption,
  DriverTripInterruptionConfirmation as Confirmation,
  TripInterruptionReason,
} from './entities/trip-interruption.entity';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'driver interruption evidence on isolated PostgreSQL',
  () => {
    jest.setTimeout(180000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let protection: { restore(): void; count(): number } | undefined;
    const point = (x = 15.32) => ({
      type: 'Point' as const,
      coordinates: [x, -4.32],
    });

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

    async function fixture() {
      const driver = await db
        .getRepository(User)
        .save({ firstName: 'Synthetic', lastName: 'Driver' });
      const passengers = await db.getRepository(User).save(
        [1, 2].map((n) => ({
          firstName: 'Synthetic',
          lastName: `Passenger ${n}`,
        })),
      );
      const trip = await db.getRepository(Trip).save({
        driverId: driver.id,
        departureLocation: 'A',
        arrivalLocation: 'B',
        departureDate: new Date(),
        startedAt: new Date(),
        totalSeats: 4,
        availableSeats: 2,
        pricePerSeat: 10000,
        status: TripStatus.ACTIVE,
        departurePoint: point(15.3),
        arrivalPoint: point(15.4),
        currentLocation: point(),
        lastLocationUpdateAt: new Date(),
      });
      const bookings = await db.getRepository(Booking).save(
        passengers.map((passenger) => ({
          tripId: trip.id,
          passengerId: passenger.id,
          numberOfSeats: 1,
          status: BookingStatus.ACCEPTED,
          pickedUp: true,
          paymentAmount: 10000,
          grossPaymentAmount: 10000,
          paymentStatus: BookingPaymentStatus.PENDING,
        })),
      );
      const trips: TripsService = Object.assign(
        Object.create(TripsService.prototype),
        {
          tripRepository: db.getRepository(Trip),
          driverTripInterruptionRepository: db.getRepository(Interruption),
          driverTripInterruptionConfirmationRepository:
            db.getRepository(Confirmation),
          invalidateDriverInterruptionCaches: jest.fn(),
          notifyPassengersAboutDriverInterruptionRequest: jest.fn(),
          findOne: (id) => db.getRepository(Trip).findOneByOrFail({ id }),
        },
      );
      // Deliberately forged destination: the real request command must discard it.
      await trips.requestDriverTripInterruption(trip.id, driver.id, {
        reason: TripInterruptionReason.OTHER,
        coordinates: { longitude: 15.4, latitude: -4.32 },
      });
      const request = await db
        .getRepository(Interruption)
        .findOneByOrFail({ tripId: trip.id });
      const service: BookingsService = Object.assign(
        Object.create(BookingsService.prototype),
        {
          bookingRepository: db.getRepository(Booking),
          // Deterministic distances only; real quote/application methods are exercised.
          calculateRouteDistanceMeters: jest.fn(async (_origin, destination) =>
            destination.coordinates[0] === 15.4 ? 10000 : 2000,
          ),
          settleDriverInterruptionFare: jest.fn(),
        },
      );
      const apply = jest.spyOn(service, 'applyDriverInterruptionFare');
      const workflow = new DriverInterruptionWorkflow(db.manager, service);
      const args = (index = 0) => ({
        requestId: request.id,
        bookingId: bookings[index].id,
      });
      const respond = (index: number) =>
        workflow.respond(
          trip.id,
          passengers[index].id,
          bookings[index].id,
          true,
        );
      const pause = () => Promise.all([respond(0), respond(1)]);
      const quote = (index = 0) =>
        workflow.quote(trip.id, passengers[index].id, args(index));
      const wait = (index = 0) =>
        workflow.decide(trip.id, passengers[index].id, {
          ...args(index),
          decision: 'wait',
        });
      const stop = (quoteId: string, index = 0) =>
        workflow.decide(trip.id, passengers[index].id, {
          ...args(index),
          decision: 'stop',
          quoteId,
        });
      const readBooking = (index = 0) =>
        db.getRepository(Booking).findOneByOrFail({ id: bookings[index].id });
      const readRequest = () =>
        db.getRepository(Interruption).findOneByOrFail({ id: request.id });
      return {
        driver,
        passengers,
        trip,
        bookings,
        request,
        service,
        apply,
        workflow,
        args,
        respond,
        pause,
        quote,
        wait,
        stop,
        readBooking,
        readRequest,
      };
    }

    it('migrates old rows without inventing server evidence or altering their position', async () => {
      const f = await fixture();
      await db
        .getRepository(Interruption)
        .update(f.request.id, { requestedLocation: point(15.4) });
      const migration = new EvidenceMigration();
      await expect(migration.down()).rejects.toThrow('Forward-only');
      await db.transaction(async (manager) => {
        // Emulate the previous schema in this connection only. Never roll back
        // the production migration or erase evidence from existing rows.
        await manager.query(
          `
          CREATE TEMP TABLE driver_trip_interruption_requests ON COMMIT DROP AS
          SELECT id, "requestedLocation" FROM public.driver_trip_interruption_requests
          WHERE id = $1
        `,
          [f.request.id],
        );
        await migration.up(manager.queryRunner!);
        const [row] = await manager.query(`
          SELECT "fareLocationRecordedAt", ST_AsGeoJSON("requestedLocation")::json AS "requestedLocation"
          FROM pg_temp.driver_trip_interruption_requests
        `);
        expect(row).toMatchObject({
          fareLocationRecordedAt: null,
          requestedLocation: point(15.4),
        });
      });
    });

    it('discards forged coordinates, freezes the last agreement and applies the server fare once', async () => {
      const f = await fixture();
      expect(f.request.requestedLocation).toBeNull();
      await f.pause();
      const frozen = await f.readRequest();
      expect(frozen.requestedLocation).toEqual(point());
      expect(frozen.fareLocationRecordedAt?.getTime()).toBe(
        f.trip.lastLocationUpdateAt!.getTime(),
      );
      const [a, b] = await Promise.all([f.quote(), f.quote()]);
      expect(a.id).toBe(b.id);
      expect(a.passengerAmount).toBe(2000);
      expect(a).not.toHaveProperty('locationRevision');
      await Promise.all([f.stop(a.id), f.stop(a.id)]);
      expect(f.apply).toHaveBeenCalledTimes(1);
      expect(Number((await f.readBooking()).paymentAmount)).toBe(2000);
      expect(
        (await db.getRepository(Trip).findOneByOrFail({ id: f.trip.id }))
          .availableSeats,
      ).toBe(3);
      expect(await f.readBooking(1)).toMatchObject({
        status: BookingStatus.ACCEPTED,
        droppedOff: false,
      });
      await f.wait(1);
      await expect(f.workflow.resume(f.trip.id, f.driver.id)).resolves.toBe(
        true,
      );
      // No push delivered: resume only writes the existing transactional outbox.
      const notices = await db.query(
        'SELECT "userId" FROM notifications WHERE "eventKey" LIKE $1',
        [`trip-start:${f.trip.id}:%`],
      );
      expect(notices).toEqual([{ userId: f.passengers[1].id }]);
    });

    it.each(['missing', 'stale', 'future'])(
      'preserves pausing and waiting with %s GPS without creating a new financial exit',
      async (state) => {
        const f = await fixture();
        await db.getRepository(Trip).update(f.trip.id, {
          lastLocationUpdateAt:
            state === 'missing'
              ? null
              : new Date(Date.now() + (state === 'stale' ? -91000 : 60000)),
        });
        await f.pause();
        expect(await f.readRequest()).toMatchObject({
          status: 'confirmed',
          requestedLocation: null,
          fareLocationRecordedAt: null,
        });
        await expect(f.quote()).rejects.toThrow('position du conducteur');
        await f.wait(0);
        await f.wait(1);
        await expect(f.workflow.resume(f.trip.id, f.driver.id)).resolves.toBe(
          true,
        );
        expect(Number((await f.readBooking()).paymentAmount)).toBe(10000);
        expect(f.service.settleDriverInterruptionFare).not.toHaveBeenCalled();
      },
    );

    it('overwrites legacy pending coordinates, but refuses a legacy confirmed quote for a new stop', async () => {
      const f = await fixture();
      await db
        .getRepository(Interruption)
        .update(f.request.id, { requestedLocation: point(15.4) });
      await f.pause();
      expect((await f.readRequest()).requestedLocation).toEqual(point());
      const quote = await f.quote();
      await db
        .getRepository(Interruption)
        .update(f.request.id, { fareLocationRecordedAt: null });
      await expect(f.quote()).rejects.toThrow('position du conducteur');
      await expect(f.stop(quote.id)).rejects.toThrow('position du conducteur');
      expect(await f.readBooking()).toMatchObject({
        status: BookingStatus.ACCEPTED,
        interruptionFareLocked: false,
      });
      expect(
        (
          await db.getRepository(Confirmation).findOneByOrFail({
            requestId: f.request.id,
            bookingId: f.bookings[0].id,
          })
        ).decision,
      ).toBeNull();
      expect(f.apply).not.toHaveBeenCalled();
      expect(f.service.settleDriverInterruptionFare).not.toHaveBeenCalled();
    });

    it('invalidates the displayed quote after a destination change even at the same fare', async () => {
      const f = await fixture();
      await f.pause();
      const first = await f.quote();
      await db.getRepository(Booking).update(f.bookings[0].id, {
        passengerDestinationPoint: point(15.49),
      });
      await expect(f.stop(first.id)).rejects.toMatchObject({
        response: { code: 'INTERRUPTION_QUOTE_CHANGED' },
      });
      expect(f.apply).not.toHaveBeenCalled();
      expect((await f.readBooking()).status).toBe(BookingStatus.ACCEPTED);
      const replacement = await f.quote();
      expect(replacement.id).not.toBe(first.id);
      expect(replacement).not.toHaveProperty('locationRevision');
      await expect(f.stop(first.id)).rejects.toMatchObject({
        status: 400, response: { code: 'INTERRUPTION_QUOTE_CHANGED' },
      });
      expect(f.apply).not.toHaveBeenCalled();
      await f.stop(replacement.id);
      expect(f.apply).toHaveBeenCalledTimes(1);
    });

    it('calculates routes outside locks and rejects changed evidence before storing the quote', async () => {
      const f = await fixture();
      await f.pause();
      const calculate = f.service.quoteDriverInterruptionFare.bind(f.service);
      jest
        .spyOn(f.service, 'quoteDriverInterruptionFare')
        .mockImplementationOnce(async (...args) => {
          const result = await calculate(...args);
          await db.transaction(async (manager) => {
            await manager.query("SET LOCAL lock_timeout = '500ms'");
            await manager.findOneOrFail(Trip, {
              where: { id: f.trip.id },
              lock: { mode: 'pessimistic_write' },
            });
            await manager.update(Interruption, f.request.id, {
              requestedLocation: point(15.35),
            });
          });
          return result;
        });
      await expect(f.quote()).rejects.toThrow('devis');
      const [{ fareQuote }] = await db.query(
        'SELECT "fareQuote" FROM driver_trip_interruption_confirmations WHERE "bookingId" = $1',
        [f.bookings[0].id],
      );
      expect(fareQuote).toBeNull();
      const quote = await f.quote();
      await db
        .getRepository(Interruption)
        .update(f.request.id, { requestedLocation: point(15.36) });
      await expect(f.stop(quote.id)).rejects.toThrow('devis');
      expect(f.apply).not.toHaveBeenCalled();
      expect(Number((await f.readBooking()).paymentAmount)).toBe(10000);
    });

    it('does not use new tracking samples to increase a frozen fare after a long pause', async () => {
      const f = await fixture();
      await f.pause();
      const frozenAt = new Date(Date.now() - 3600000);
      await db.getRepository(Interruption).update(f.request.id, {
        confirmedAt: frozenAt,
        fareLocationRecordedAt: new Date(frozenAt.getTime() - 1000),
      });
      await db.getRepository(Trip).update(f.trip.id, {
        currentLocation: point(15.4),
        lastLocationUpdateAt: new Date(),
      });
      const quote = await f.quote();
      expect(quote.passengerAmount).toBe(2000);
      await f.stop(quote.id);
      expect(Number((await f.readBooking()).paymentAmount)).toBe(2000);
    });

    it('keeps already committed legacy settlements retryable without rewriting their booking', async () => {
      const f = await fixture();
      await f.pause();
      const quote = await f.quote();
      jest
        .mocked(f.service.settleDriverInterruptionFare)
        .mockRejectedValueOnce(new Error('simulated unavailable settlement'));
      await expect(f.stop(quote.id)).rejects.toThrow('simulated');
      await db
        .getRepository(Interruption)
        .update(f.request.id, { fareLocationRecordedAt: null });
      await db.query(
        `UPDATE driver_trip_interruption_confirmations SET "fareQuote" = "fareQuote" - 'locationRevision' WHERE "bookingId" = $1`,
        [f.bookings[0].id],
      );
      const errors = jest.fn();
      await f.workflow.retryPendingSettlements(errors);
      expect(errors).not.toHaveBeenCalled();
      expect(f.apply).toHaveBeenCalledTimes(1);
      expect(Number((await f.readBooking()).paymentAmount)).toBe(2000);
      expect(
        (
          await db.getRepository(Confirmation).findOneByOrFail({
            requestId: f.request.id,
            bookingId: f.bookings[0].id,
          })
        ).settledAt,
      ).not.toBeNull();
    });

    it('never allows a nonparticipant or wrong quote to finalize a booking', async () => {
      const f = await fixture();
      await f.pause();
      await expect(
        f.workflow.quote(f.trip.id, f.driver.id, f.args()),
      ).rejects.toThrow('réservation');
      const quote = await f.quote();
      await expect(
        f.workflow.decide(f.trip.id, f.passengers[1].id, {
          ...f.args(),
          decision: 'stop',
          quoteId: quote.id,
        }),
      ).rejects.toThrow('réservation');
      await expect(
        f.stop('00000000-0000-4000-8000-000000000000'),
      ).rejects.toThrow('montant affiché');
      expect(f.apply).not.toHaveBeenCalled();
      expect(protection?.count()).toBe(0);
    });
  },
);
