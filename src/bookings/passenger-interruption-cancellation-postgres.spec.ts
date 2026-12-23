import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { Booking, BookingStatus } from './entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { User } from '../users/entities/user.entity';
import { PassengerTripInterruptionRequest, TripInterruptionReason, TripInterruptionStatus } from '../trips/entities/trip-interruption.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { isPassengerStopCancellationDeliverable } from '../notifications/passenger-stop-cancellation-delivery';
import { BookingsService } from './bookings.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('passenger stop cancellation on disposable PostgreSQL', () => {
  jest.setTimeout(180000);
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  let isolation: { restore(): void; count(): number } | undefined;
  beforeAll(async () => {
    db = await cluster.start();
    isolation = require('../../test/load/isolation.cjs').restrictConnections([(db.options as { port: number }).port]);
    db.setOptions({ entities: typeOrmEntities });
    await (db as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
    await db.synchronize();
  });
  afterAll(async () => { isolation?.restore(); await cluster.stop(); });

  async function fixture() {
    const driver = await db.getRepository(User).save({ firstName: 'Synthetic', lastName: 'Driver' });
    const passenger = await db.getRepository(User).save({ firstName: 'Synthetic', lastName: 'Passenger' });
    const trip = await db.getRepository(Trip).save({ driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B',
      departureDate: new Date(), totalSeats: 4, availableSeats: 3, pricePerSeat: 8000, status: TripStatus.ACTIVE });
    const booking = await db.getRepository(Booking).save({ tripId: trip.id, passengerId: passenger.id, status: BookingStatus.ACCEPTED,
      pickedUp: true, paymentAmount: 8000, grossPaymentAmount: 8000, numberOfSeats: 1 });
    const request = await db.getRepository(PassengerTripInterruptionRequest).save({ bookingId: booking.id, tripId: trip.id,
      passengerId: passenger.id, reason: TripInterruptionReason.OTHER, status: TripInterruptionStatus.PENDING });
    const service: any = Object.assign(Object.create(BookingsService.prototype), {
      dataSource: db, bookingRepository: db.getRepository(Booking),
      passengerTripInterruptionRepository: db.getRepository(PassengerTripInterruptionRequest),
      invalidateBookingCaches: jest.fn(), rideAlertChanges: { enqueue: jest.fn() },
      findOne: id => db.getRepository(Booking).findOneByOrFail({ id }),
    });
    const cancel = () => service.cancelPassengerTripInterruption(booking.id, passenger.id, request.id);
    const read = () => db.getRepository(PassengerTripInterruptionRequest).findOneByOrFail({ id: request.id });
    const notices = () => db.getRepository(Notification).findBy({ eventKey: `passenger-interruption:${request.id}:cancelled` });
    return { driver, passenger, trip, booking, request, service, cancel, read, notices };
  }

  it('retries are idempotent, notify the right driver once and preserve the booking and fare', async () => {
    const f = await fixture(); await f.cancel(); await f.cancel();
    expect((await f.read()).status).toBe('cancelled');
    const notices = await f.notices(); expect(notices).toHaveLength(1); expect(notices[0].userId).toBe(f.driver.id);
    expect(await isPassengerStopCancellationDeliverable(db.manager, notices[0])).toBe(true);
    const booking = await db.getRepository(Booking).findOneByOrFail({ id: f.booking.id });
    expect(booking.status).toBe(BookingStatus.ACCEPTED); expect(Number(booking.paymentAmount)).toBe(8000);
    expect(booking.droppedOff).toBe(false);
  });

  it('an old retry cannot remove the next pending request or deliver its obsolete notification', async () => {
    const f = await fixture(); await f.cancel();
    const next = await db.getRepository(PassengerTripInterruptionRequest).save({ bookingId: f.booking.id, tripId: f.trip.id,
      passengerId: f.passenger.id, reason: TripInterruptionReason.EMERGENCY, status: TripInterruptionStatus.PENDING });
    await f.cancel();
    expect((await db.getRepository(PassengerTripInterruptionRequest).findOneByOrFail({ id: next.id })).status).toBe('pending');
    expect(await isPassengerStopCancellationDeliverable(db.manager, (await f.notices())[0])).toBe(false);
  });

  it('two simultaneous cancellations persist only one notification', async () => {
    const f = await fixture(); const outcomes = await Promise.allSettled([f.cancel(), f.cancel()]);
    expect(outcomes.some(r => r.status === 'fulfilled')).toBe(true);
    expect((await f.read()).status).toBe('cancelled'); expect(await f.notices()).toHaveLength(1);
  });

  it('a driver decision holding the request row wins against the waiting cancellation', async () => {
    const f = await fixture(); const runner = db.createQueryRunner(); await runner.connect(); await runner.startTransaction();
    let cancelRead!: () => void;
    const readDone = new Promise<void>(resolve => { cancelRead = resolve; });
    const repository = db.getRepository(PassengerTripInterruptionRequest);
    f.service.passengerTripInterruptionRepository = { findOne: async options => {
      const row = await repository.findOne(options); cancelRead(); return row;
    } };
    try {
      await runner.manager.findOne(PassengerTripInterruptionRequest, { where: { id: f.request.id }, lock: { mode: 'pessimistic_write' } });
      const cancelled = f.cancel().then(() => 'cancelled', error => error.getStatus());
      await readDone;
      await runner.manager.update(PassengerTripInterruptionRequest, f.request.id, { status: TripInterruptionStatus.COMPLETED, completedAt: new Date() });
      await runner.commitTransaction();
      expect(await cancelled).toBe(409); expect((await f.read()).status).toBe('completed'); expect(await f.notices()).toHaveLength(0);
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); }
  });

  it('a cancellation winning during the driver fare calculation prevents the actual confirmation service from applying any fare', async () => {
    const f = await fixture(); let quoteRead!: () => void, finishQuote!: () => void;
    const ready = new Promise<void>(resolve => { quoteRead = resolve; });
    const wait = new Promise<void>(resolve => { finishQuote = resolve; });
    f.service.preparePassengerInterruptionFare = async () => { quoteRead(); await wait; return { quote: {}, evidence: {} }; };
    f.service.applyDriverInterruptionFare = jest.fn();
    const confirmed = f.service.confirmPassengerTripInterruption(f.booking.id, f.driver.id).then(() => 'confirmed', error => error.getStatus());
    await ready;
    try { await f.cancel(); } finally { finishQuote(); }
    expect(await confirmed).toBe(409); expect(f.service.applyDriverInterruptionFare).not.toHaveBeenCalled();
    expect((await f.read()).status).toBe('cancelled');
  });

  it('notification failure rolls back the pending request update', async () => {
    const f = await fixture();
    f.service.dataSource = { transaction: work => db.transaction(async manager => {
      const scoped = Object.create(manager);
      scoped.createQueryBuilder = () => { throw new Error('synthetic outbox failure'); };
      return work(scoped);
    }) };
    await expect(f.cancel()).rejects.toThrow('synthetic outbox failure');
    expect((await f.read()).status).toBe('pending'); expect(await f.notices()).toHaveLength(0);
  });

  it('finished bookings suppress delayed cancellation pushes and make no external connections', async () => {
    const f = await fixture(); await f.cancel();
    await db.getRepository(Booking).update(f.booking.id, { status: BookingStatus.COMPLETED, droppedOff: true });
    expect(await isPassengerStopCancellationDeliverable(db.manager, (await f.notices())[0])).toBe(false);
    expect(isolation?.count()).toBe(0);
  });
});
