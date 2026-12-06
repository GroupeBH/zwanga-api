import { DataSource, type Point } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { typeOrmEntities } from '../../database/entities';
import { BookingWaitingAndStops1780000154000 } from '../../database/migrations/1780000154000-BookingWaitingAndStops';
import { Booking, BookingPaymentStatus, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import { BookingWaitingService } from './booking-waiting.service';
import { BookingWaitingProgressService } from './booking-waiting-progress.service';

// Fresh loopback cluster only; never loads .env or application connection URLs. Needs PostGIS.
const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('paid waiting and stops on disposable PostgreSQL/PostGIS', () => {
  jest.setTimeout(240000);
  const cluster = new IsolatedPostgres(bin!);
  const migration = new BookingWaitingAndStops1780000154000();
  const cache = { del: jest.fn() };
  const history = { getDriverLocationHistory: jest.fn() };
  let db: DataSource, waiting: BookingWaitingService, progress: BookingWaitingProgressService;
  let driver: User, passenger: User, stranger: User;

  const PICKUP: Point = { type: 'Point', coordinates: [15.3, -4.32] };
  const north = (meters: number): Point => ({ type: 'Point', coordinates: [15.3, -4.32 + meters / 111_195] });
  const ago = (minutes: number, seconds = 0) => new Date(Date.now() - minutes * 60_000 - seconds * 1000);
  const migrate = async (direction: 'up' | 'down') => {
    const runner = db.createQueryRunner();
    try { await migration[direction](runner); } finally { await runner.release(); }
  };
  /** A driver has at most one active trip: every ride gets its own driver, kept in `driver`. */
  const ride = async (booking: Partial<Booking> = {}, trip: Partial<Trip> = {}) => {
    driver = await db.getRepository(User).save({ firstName: 'Jean', lastName: 'Conducteur' });
    const savedTrip = await db.getRepository(Trip).save({
      driverId: driver.id, departureLocation: 'Gombe', arrivalLocation: 'Limete', departureDate: ago(120),
      pricePerSeat: 10000, availableSeats: 3, status: TripStatus.ACTIVE, departurePoint: PICKUP,
      currentLocation: PICKUP, lastLocationUpdateAt: new Date(), ...trip,
    });
    const savedBooking = await db.getRepository(Booking).save({
      tripId: savedTrip.id, passengerId: passenger.id, status: BookingStatus.ACCEPTED, pickedUp: true, pickedUpAt: new Date(),
      paymentStatus: BookingPaymentStatus.PENDING, paymentMode: TripPaymentMode.CASH, paymentAmount: 10000, grossPaymentAmount: 10000,
      passengerOriginPoint: PICKUP, passengerCurrentLocation: PICKUP, passengerLastLocationUpdateAt: new Date(), ...booking,
    });
    return { tripId: savedTrip.id, id: savedBooking.id };
  };
  const price = async (id: string) => (await db.query(
    `SELECT "paymentAmount"::float AS passenger, "grossPaymentAmount"::float AS gross, "waitingFeeAmount"::float AS fee,
        "zwangaSubsidyAmount"::float AS subsidy, "passengerPaymentRate"::float AS rate,
        "activeStopStartedAt" IS NOT NULL AS stop, "pickupWaitSettledAt" IS NOT NULL AS settled,
        "passengerSeparatedSince" IS NOT NULL AS separated
      FROM bookings WHERE id = $1`, [id]))[0];
  const waits = (id: string) => db.query(
    `SELECT kind, status, "endReason", "billableMinutes", "feeAmount"::float AS fee, "feeStatus", "feeNotChargedReason" AS reason
      FROM booking_waits WHERE "bookingId" = $1 ORDER BY "createdAt", id`, [id]);
  const notices = async (id: string) => (await db.query(
    `SELECT data->>'type' AS type, "userId" FROM notifications WHERE data->>'bookingId' = $1 ORDER BY "createdAt", "eventKey"`, [id]))
    .map((row: { type: string; userId: string }) => `${row.type}:${row.userId === passenger.id ? 'passenger' : 'driver'}`);
  const tick = async (id: string) => {
    const booking = await db.getRepository(Booking).findOneOrFail({ where: { id }, relations: ['trip'] });
    await progress.onRideProgress(booking);
    return booking;
  };
  /** Starts a stop and moves its beginning into the past. */
  const stopStartedAgo = async (id: string, minutes: number, seconds = 0) => {
    const stop = await waiting.requestStop(id, passenger.id, { note: 'Pharmacie' });
    await waiting.startStop(id, stop.id, driver.id);
    await db.query(`UPDATE booking_waits SET "startedAt" = $2 WHERE id = $1`, [stop.id, ago(minutes, seconds)]);
    await db.query(`UPDATE bookings SET "activeStopStartedAt" = $2 WHERE id = $1`, [id, ago(minutes, seconds)]);
    return stop.id;
  };

  beforeAll(async () => {
    db = await cluster.start();
    db.setOptions({ entities: typeOrmEntities });
    await (db as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    await db.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await db.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
    await db.synchronize();
    // Replace what the entities produced by the actual additive migration.
    await db.query(`DROP TABLE booking_passenger_separations, booking_waits;
      ALTER TABLE bookings DROP COLUMN "waitingFeeAmount", DROP COLUMN "pickupWaitSettledAt", DROP COLUMN "pickupWaitNoticeAt",
        DROP COLUMN "pickupWaitEndedAt", DROP COLUMN "activeStopStartedAt", DROP COLUMN "passengerSeparatedSince"`);
    await migrate('up');
    [passenger, stranger] = await db.getRepository(User).save([
      { firstName: 'Awa', lastName: 'Passagère' }, { firstName: 'Autre', lastName: 'Personne' },
    ]);
    waiting = new BookingWaitingService(db, cache as never);
    progress = new BookingWaitingProgressService(db, waiting, history as never);
  });
  afterAll(async () => { await cluster.stop(); }, 60000);
  beforeEach(() => { jest.clearAllMocks(); history.getDriverLocationHistory.mockResolvedValue(null); });

  it('can be applied twice and exempts rides already at the pickup point', async () => {
    const waitingRide = await ride({ pickedUp: false, pickedUpAt: null, driverPickupArrivedAt: ago(20) });
    const noArrival = await ride({ pickedUp: false, pickedUpAt: null });
    await migrate('up');
    expect(await price(waitingRide.id)).toMatchObject({ settled: true, fee: 0, passenger: 10000 });
    expect(await price(noArrival.id)).toMatchObject({ settled: false, fee: 0 });
    // Exempted: boarding later bills nothing for a wait that predates the rule.
    await db.query(`UPDATE bookings SET "pickedUp" = true, "pickedUpAt" = now() WHERE id = $1`, [waitingRide.id]);
    expect(await waiting.settlePickupWait(waitingRide.id)).toBeNull();
    expect(await waits(waitingRide.id)).toEqual([]);
  });

  it('runs a stop from request to fee: 5 free minutes, then 100 FC per complete minute', async () => {
    const { id } = await ride();
    await expect(waiting.requestStop(id, stranger.id, {})).rejects.toMatchObject({ status: 404 });
    const stop = await waiting.requestStop(id, passenger.id, { note: '  Pharmacie ' });
    expect(stop).toMatchObject({ status: 'requested', note: 'Pharmacie', freeMinutes: 5, ratePerMinute: 100 });
    await expect(waiting.requestStop(id, passenger.id, {})).rejects.toMatchObject({ status: 409 });
    await expect(waiting.startStop(id, stop.id, passenger.id)).rejects.toMatchObject({ status: 403 });
    expect(await waiting.startStop(id, stop.id, driver.id)).toMatchObject({ status: 'active' });
    expect(await price(id)).toMatchObject({ stop: true, passenger: 10000 });
    await db.query(`UPDATE booking_waits SET "startedAt" = $2 WHERE id = $1`, [stop.id, ago(12, 30)]);

    const live = await waiting.read(id, driver.id);
    expect(live.stop).toMatchObject({ id: stop.id, status: 'active', estimate: { billableMinutes: 7, feeAmount: 700 } });
    expect(live).toMatchObject({ canRequestStop: false, totalFeeAmount: 0, terms: { freeMinutes: 5, ratePerMinute: 100 } });
    await expect(waiting.read(id, stranger.id)).rejects.toMatchObject({ status: 403 });

    expect(await waiting.endStop(id, stop.id, passenger.id)).toMatchObject({ status: 'ended', endReason: 'passenger_returned', billableMinutes: 7, feeAmount: 700, feeStatus: 'charged' });
    expect(await price(id)).toMatchObject({ passenger: 10700, gross: 10700, fee: 700, subsidy: 0, stop: false });
    await expect(waiting.endStop(id, stop.id, driver.id)).rejects.toMatchObject({ status: 409 });
    expect(await price(id)).toMatchObject({ passenger: 10700, fee: 700 });
    expect(await notices(id)).toEqual([
      'booking_stop_requested:driver', 'booking_stop_started:passenger', 'booking_stop_ended:driver', 'booking_stop_ended:passenger',
    ]);
    expect((await waiting.read(id, passenger.id))).toMatchObject({ stop: null, canRequestStop: true, totalFeeAmount: 700 });
    expect(cache.del).toHaveBeenCalled();
  });

  it('adds a second stop on top of the first and never subsidises the fee', async () => {
    const { id } = await ride({ paymentAmount: 4000, grossPaymentAmount: 10000, zwangaSubsidyAmount: 6000, firstTripSubsidyApplied: true, passengerPaymentRate: 0.4 });
    await waiting.endStop(id, await stopStartedAgo(id, 8, 10), driver.id);
    expect(await price(id)).toMatchObject({ passenger: 4300, gross: 10300, subsidy: 6000, fee: 300 });
    await waiting.endStop(id, await stopStartedAgo(id, 6, 5), passenger.id);
    const final = await price(id);
    expect(final).toMatchObject({ passenger: 4400, gross: 10400, subsidy: 6000, fee: 400 });
    expect(final.rate).toBeCloseTo(4400 / 10400, 5);
  });

  it('charges nothing for a short stop and tells both people it is over', async () => {
    const { id } = await ride();
    expect(await waiting.endStop(id, await stopStartedAgo(id, 4, 50), driver.id)).toMatchObject({ endReason: 'driver_resumed', billableMinutes: 0, feeAmount: 0, feeStatus: 'none' });
    expect(await price(id)).toMatchObject({ passenger: 10000, gross: 10000, fee: 0 });
    expect(await notices(id)).toEqual(expect.arrayContaining(['booking_stop_ended:driver', 'booking_stop_ended:passenger']));
  });

  it('refuses a return declared far from the vehicle but lets the driver resume', async () => {
    const { id } = await ride({ passengerCurrentLocation: north(300) });
    const stopId = await stopStartedAgo(id, 7);
    await expect(waiting.endStop(id, stopId, passenger.id)).rejects.toMatchObject({ status: 409, response: { code: 'BOOKING_STOP_PASSENGER_AWAY' } });
    expect(await waits(id)).toEqual([expect.objectContaining({ status: 'active' })]);
    // Without a recent passenger position the declaration is trusted.
    await db.query(`UPDATE bookings SET "passengerLastLocationUpdateAt" = now() - interval '10 minutes' WHERE id = $1`, [id]);
    expect(await waiting.endStop(id, stopId, passenger.id)).toMatchObject({ status: 'ended', feeAmount: 200 });
  });

  it('records the fee without touching a price whose settlement has started', async () => {
    const { id } = await ride();
    const stopId = await stopStartedAgo(id, 9);
    await db.query(`UPDATE bookings SET "paymentStatus" = 'succeeded', "paidAt" = now() WHERE id = $1`, [id]);
    expect(await waiting.endStop(id, stopId, driver.id)).toMatchObject({ feeAmount: 400, feeStatus: 'not_charged', feeNotChargedReason: 'payment_started' });
    expect(await price(id)).toMatchObject({ passenger: 10000, gross: 10000, fee: 0, stop: false });
    await expect(waiting.requestStop(id, passenger.id, {})).rejects.toMatchObject({ status: 400 });
  });

  it('handles refusal, withdrawal and expiry without any fee', async () => {
    const { id } = await ride();
    const declined = await waiting.requestStop(id, passenger.id, {});
    await expect(waiting.declineStop(id, declined.id, passenger.id, {})).rejects.toMatchObject({ status: 403 });
    expect(await waiting.declineStop(id, declined.id, driver.id, { reason: ' Voie rapide ' })).toMatchObject({ status: 'declined', declineReason: 'Voie rapide' });
    const cancelled = await waiting.requestStop(id, passenger.id, {});
    await expect(waiting.cancelStop(id, cancelled.id, driver.id)).rejects.toMatchObject({ status: 404 });
    expect(await waiting.cancelStop(id, cancelled.id, passenger.id)).toMatchObject({ status: 'cancelled' });
    const expired = await waiting.requestStop(id, passenger.id, {});
    await db.query(`UPDATE booking_waits SET "expiresAt" = now() - interval '1 second' WHERE id = $1`, [expired.id]);
    expect(await waiting.startStop(id, expired.id, driver.id)).toMatchObject({ status: 'expired', startedAt: null });
    expect(await waiting.requestStop(id, passenger.id, {})).toMatchObject({ status: 'requested' });
    expect((await waits(id)).map((wait: { status: string }) => wait.status)).toEqual(['declined', 'cancelled', 'expired', 'requested']);
    expect(await price(id)).toMatchObject({ passenger: 10000, fee: 0, stop: false });
    expect(await notices(id)).toEqual(expect.arrayContaining(['booking_stop_declined:passenger', 'booking_stop_cancelled:driver']));
  });

  it('only allows stops on board of a ride in progress', async () => {
    const waitingAtPickup = await ride({ pickedUp: false, pickedUpAt: null });
    const arrived = await ride({ droppedOff: true, droppedOffAt: new Date() });
    const notStarted = await ride({}, { status: TripStatus.PENDING });
    for (const { id } of [waitingAtPickup, arrived, notStarted])
      await expect(waiting.requestStop(id, passenger.id, {})).rejects.toMatchObject({ status: 400, response: { code: 'BOOKING_STOP_UNAVAILABLE' } });
  });

  it('bills the wait at the pickup point once, when boarding is validated', async () => {
    const { id } = await ride({ driverPickupArrivedAt: ago(12, 20) });
    expect(await waiting.settlePickupWait(id)).toMatchObject({ paymentAmount: 10700, grossPaymentAmount: 10700, waitingFeeAmount: 700 });
    expect(await waiting.settlePickupWait(id)).toBeNull();
    expect(await price(id)).toMatchObject({ passenger: 10700, gross: 10700, fee: 700, settled: true });
    expect(await waits(id)).toEqual([{ kind: 'pickup', status: 'ended', endReason: 'boarding_validated', billableMinutes: 7, fee: 700, feeStatus: 'charged', reason: null }]);
    expect(await notices(id)).toEqual(['booking_pickup_wait_charged:driver', 'booking_pickup_wait_charged:passenger']);
    expect((await waiting.read(id, passenger.id)).pickup).toMatchObject({ status: 'settled', kind: 'pickup', feeAmount: 700 });
  });

  it('measures the pickup wait up to the earliest proof that the driver stopped waiting', async () => {
    const together = await ride({ driverPickupArrivedAt: ago(12, 20) });
    await waiting.settlePickupWait(together.id, ago(4));
    expect(await price(together.id)).toMatchObject({ fee: 300 });

    const left = await ride({ driverPickupArrivedAt: ago(30), pickedUpAt: new Date() });
    await db.query(`UPDATE bookings SET "pickupWaitEndedAt" = $2 WHERE id = $1`, [left.id, ago(23, 30)]);
    await waiting.settlePickupWait(left.id);
    expect(await price(left.id)).toMatchObject({ fee: 100 });

    const early = await ride({ driverPickupArrivedAt: ago(20) }, { departureDate: ago(6, 30) });
    await waiting.settlePickupWait(early.id);
    expect(await price(early.id)).toMatchObject({ fee: 100 });

    const short = await ride({ driverPickupArrivedAt: ago(3) });
    expect(await waiting.settlePickupWait(short.id)).toBeNull();
    expect(await waits(short.id)).toEqual([expect.objectContaining({ kind: 'pickup', billableMinutes: 0, fee: 0, feeStatus: 'none' })]);
    expect(await notices(short.id)).toEqual([]);
  });

  it('bills no pickup wait when boarding is validated far away with no trace of the departure', async () => {
    const { id } = await ride({ driverPickupArrivedAt: ago(40) }, { currentLocation: north(900) });
    expect(await waiting.settlePickupWait(id)).toBeNull();
    expect(await waits(id)).toEqual([expect.objectContaining({ endReason: 'departure_unknown', fee: 0 })]);
    const noArrival = await ride();
    expect(await waiting.settlePickupWait(noArrival.id)).toBeNull();
    expect(await price(noArrival.id)).toMatchObject({ settled: true, fee: 0 });
    expect(await waits(noArrival.id)).toEqual([]);
  });

  it('tells the passenger the rule on arrival and once when waiting becomes paid', async () => {
    const { id } = await ride({ pickedUp: false, pickedUpAt: null, driverPickupArrivedAt: ago(5, 10) });
    const booking = await db.getRepository(Booking).findOneOrFail({ where: { id }, relations: ['trip'] });
    await waiting.notifyDriverWaiting(booking);
    await waiting.notifyDriverWaiting(booking);
    await tick(id);
    await tick(id);
    expect(await notices(id)).toEqual(['booking_pickup_wait_started:passenger', 'booking_pickup_wait_paid_started:passenger']);
    expect((await waiting.read(id, passenger.id)).pickup).toMatchObject({ status: 'waiting', estimate: { billableMinutes: 0 } });
    const free = await ride({ pickedUp: false, pickedUpAt: null, driverPickupArrivedAt: ago(9), paymentAmount: 0, grossPaymentAmount: 0 });
    await tick(free.id);
    expect(await notices(free.id)).toEqual([]);
  });

  it('ends the pickup wait at the last position recorded at the pickup point once the vehicle leaves', async () => {
    const { id, tripId } = await ride({ pickedUp: false, pickedUpAt: null, driverPickupArrivedAt: ago(20) });
    await db.getRepository(Trip).update(tripId, { currentLocation: north(400), lastLocationUpdateAt: new Date() });
    const lastThere = ago(11);
    history.getDriverLocationHistory.mockResolvedValue({ previous: null, current: null, samples: [
      { latitude: PICKUP.coordinates[1], longitude: 15.3, recordedAt: ago(15).toISOString() },
      { latitude: north(60).coordinates[1], longitude: 15.3, recordedAt: lastThere.toISOString() },
      { latitude: north(400).coordinates[1], longitude: 15.3, recordedAt: ago(1).toISOString() },
    ] });
    await tick(id);
    const [{ ended }] = await db.query(`SELECT "pickupWaitEndedAt" AS ended FROM bookings WHERE id = $1`, [id]);
    expect(new Date(ended).getTime()).toBe(lastThere.getTime());
    // Boarding validated much later in the ride: only the 9 minutes actually spent waiting count.
    await db.query(`UPDATE bookings SET "pickedUp" = true, "pickedUpAt" = now() WHERE id = $1`, [id]);
    const boarded = await tick(id);
    expect(Number(boarded.paymentAmount)).toBe(10400);
    expect(await price(id)).toMatchObject({ passenger: 10400, fee: 400, settled: true });
  });

  it('closes a stop left behind when the vehicle drives away, and at the one-hour ceiling', async () => {
    const moved = await ride();
    await stopStartedAgo(moved.id, 10, 5);
    await tick(moved.id);
    expect(await waits(moved.id)).toEqual([expect.objectContaining({ status: 'active' })]);
    expect(await notices(moved.id)).toContain('booking_stop_paid_started:passenger');
    await tick(moved.id);
    expect((await notices(moved.id)).filter((type: string) => type.startsWith('booking_stop_paid_started'))).toHaveLength(1);
    await db.getRepository(Trip).update(moved.tripId, { currentLocation: north(200), lastLocationUpdateAt: new Date() });
    const booking = await tick(moved.id);
    expect(await waits(moved.id)).toEqual([expect.objectContaining({ status: 'ended', endReason: 'vehicle_moved', billableMinutes: 5, fee: 500, feeStatus: 'charged' })]);
    expect(Number(booking.paymentAmount)).toBe(10500);
    expect(booking.activeStopStartedAt).toBeNull();

    const forgotten = await ride();
    await stopStartedAgo(forgotten.id, 200);
    await tick(forgotten.id);
    expect(await waits(forgotten.id)).toEqual([expect.objectContaining({ status: 'ended', endReason: 'max_duration', billableMinutes: 55, fee: 5500 })]);
    expect(await price(forgotten.id)).toMatchObject({ passenger: 15500, stop: false });
  });

  it('traces the periods during which an onboard passenger is away from the vehicle', async () => {
    const { id } = await ride({ pickupWaitSettledAt: new Date() } as Partial<Booking>);
    const stopId = await stopStartedAgo(id, 1);
    const separation = async () => (await db.query(
      `SELECT "startDistanceMeters" AS start, "maxDistanceMeters" AS max, "endedAt" IS NOT NULL AS ended, "endReason" AS reason, "waitId"
        FROM booking_passenger_separations WHERE "bookingId" = $1 ORDER BY "startedAt"`, [id]));
    const passengerAt = (meters: number) => db.query(
      `UPDATE bookings SET "passengerCurrentLocation" = ST_SetSRID(ST_MakePoint(15.3, $2), 4326)::geography, "passengerLastLocationUpdateAt" = now() WHERE id = $1`,
      [id, north(meters).coordinates[1]]);
    await passengerAt(60);
    await tick(id);
    expect(await separation()).toEqual([]);
    await passengerAt(120);
    await tick(id);
    expect(await separation()).toEqual([{ start: 120, max: 120, ended: false, reason: null, waitId: stopId }]);
    expect(await price(id)).toMatchObject({ separated: true });
    await passengerAt(310);
    await tick(id);
    await passengerAt(70);
    await tick(id);
    expect(await separation()).toEqual([expect.objectContaining({ start: 120, max: 310, ended: false })]);
    await passengerAt(20);
    await tick(id);
    expect(await separation()).toEqual([{ start: 120, max: 310, ended: true, reason: 'rejoined', waitId: stopId }]);
    expect(await price(id)).toMatchObject({ separated: false });
    expect((await waiting.read(id, driver.id)).separations).toEqual([expect.objectContaining({ waitId: stopId, maxDistanceMeters: 310 })]);
    // A stale passenger position proves nothing either way.
    await db.query(`UPDATE bookings SET "passengerCurrentLocation" = ST_SetSRID(ST_MakePoint(15.3, -4.4), 4326)::geography,
      "passengerLastLocationUpdateAt" = now() - interval '10 minutes' WHERE id = $1`, [id]);
    await tick(id);
    expect(await separation()).toHaveLength(1);
  });

  it('issues no SQL for a ride with nothing to bill or trace, and never throws', async () => {
    const { id } = await ride({ pickupWaitSettledAt: new Date() } as Partial<Booking>);
    const booking = await db.getRepository(Booking).findOneOrFail({ where: { id }, relations: ['trip'] });
    const query = jest.spyOn(db, 'query'), transaction = jest.spyOn(db, 'transaction');
    await progress.onRideProgress(booking);
    expect(query).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    transaction.mockRejectedValueOnce(new Error('connection lost'));
    booking.passengerCurrentLocation = north(500);
    await expect(progress.onRideProgress(booking)).resolves.toBeUndefined();
    query.mockRestore();
    transaction.mockRestore();
  });

  it('closes a stop still open when the ride ended, without changing the settled price', async () => {
    const { id } = await ride();
    await stopStartedAgo(id, 30);
    await db.query(`UPDATE bookings SET status = 'completed', "droppedOff" = true, "droppedOffAt" = now() WHERE id = $1`, [id]);
    const view = await waiting.read(id, passenger.id);
    expect(view).toMatchObject({ stop: null, canRequestStop: false, totalFeeAmount: 0 });
    expect(await waits(id)).toEqual([expect.objectContaining({ status: 'ended', endReason: 'ride_finished', fee: 2500, feeStatus: 'not_charged', reason: 'ride_finished' })]);
    expect(await price(id)).toMatchObject({ passenger: 10000, stop: false });
  });

  it('enforces one open stop and one pickup wait per booking in the database', async () => {
    const { id, tripId } = await ride();
    const insert = (kind: string, status: string) => db.query(
      `INSERT INTO booking_waits ("bookingId","tripId","passengerId","driverId",kind,status,"startedAt","endedAt","freeMinutes","ratePerMinute","maxBillableMinutes")
        VALUES ($1,$2,$3,$4,$5,$6::varchar,now(),CASE WHEN $6::varchar = 'ended' THEN now() END,5,100,55)`,
      [id, tripId, passenger.id, driver.id, kind, status]);
    await insert('stop', 'active');
    await expect(insert('stop', 'requested')).rejects.toThrow('IDX_booking_waits_one_open_stop');
    await insert('stop', 'ended');
    await insert('pickup', 'ended');
    await expect(insert('pickup', 'ended')).rejects.toThrow('IDX_booking_waits_one_pickup');
    await expect(insert('detour', 'ended')).rejects.toThrow('check');
    await expect(db.query(`UPDATE booking_waits SET "startedAt" = NULL WHERE "bookingId" = $1 AND status = 'active'`, [id])).rejects.toThrow('check');
    await db.query('DELETE FROM bookings WHERE id = $1', [id]);
    expect(await waits(id)).toEqual([]);
  });

  it('can be rolled back while keeping the prices already agreed', async () => {
    const { id } = await ride();
    await waiting.endStop(id, await stopStartedAgo(id, 7), driver.id);
    await migrate('down');
    expect(await db.query(`SELECT to_regclass('booking_waits') AS waits, to_regclass('booking_passenger_separations') AS separations`)).toEqual([{ waits: null, separations: null }]);
    expect(await db.query(`SELECT "paymentAmount"::float AS passenger FROM bookings WHERE id = $1`, [id])).toEqual([{ passenger: 10200 }]);
    expect(await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'bookings' AND column_name = 'waitingFeeAmount'`)).toEqual([]);
  });
});
