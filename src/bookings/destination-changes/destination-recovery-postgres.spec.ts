import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { typeOrmEntities } from '../../database/entities';
import { DestinationRecovery1780000164000 } from '../../database/migrations/1780000164000-DestinationRecovery';
import { RememberDriverRequestRefusals1780000095000 } from '../../database/migrations/1780000095000-RememberDriverRequestRefusals';
import { PassengerDriverChangeReason1780000102000 } from '../../database/migrations/1780000102000-PassengerDriverChangeReason';
import { Booking, BookingPaymentStatus, BookingStatus } from '../entities/booking.entity';
import { BookingsService } from '../bookings.service';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { TripRequest } from '../../trip-requests/entities/trip-request.entity';
import { PassengerTripInterruptionRequest } from '../../trips/entities/trip-interruption.entity';
import { BookingDestinationChange, BookingDestinationChangeStatus } from './booking-destination-change.entity';
import { DestinationRecovery } from './destination-recovery.entity';
import { DestinationRecoveryService } from './destination-recovery.service';
import { saveDestinationRecoveryRequest } from '../../trip-requests/destination-recovery-request';
import { calculateInterruptionFare } from '../interruption-fare';
import { PaymentTransaction, PaymentMethod } from '../../payments/entities/payment-transaction.entity';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('destination recovery on isolated PostgreSQL', () => {
  jest.setTimeout(180000);
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  let protection: { restore(): void; count(): number } | undefined;
  const point = (x = 15.3, y = -4.32) => ({ type: 'Point' as const, coordinates: [x, y] });
  const migration = new DestinationRecovery1780000164000();
  beforeAll(async () => {
    db = await cluster.start();
    protection = require('../../../test/load/isolation.cjs').restrictConnections([(db.options as { port: number }).port]);
    db.setOptions({ entities: typeOrmEntities });
    await (db as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
    await db.synchronize();
    await db.query('DROP TABLE booking_destination_recoveries');
    const runner = db.createQueryRunner();
    try {
      await migration.up(runner);
      await migration.down(runner);
      await migration.up(runner);
      // Empty legacy history used only by the refusal migration's backfill.
      await runner.query('CREATE TABLE nearby_driver_ring_events ("driverId" uuid, "requestId" uuid, "declinedAt" timestamptz)');
      await runner.query('CREATE TABLE trip_request_dispatch_offers ("driverId" uuid, "requestId" uuid, status text)');
      await new RememberDriverRequestRefusals1780000095000().up(runner);
      await new PassengerDriverChangeReason1780000102000().up(runner);
    } finally { await runner.release(); }
  });
  afterAll(async () => { protection?.restore(); await cluster.stop(); });

  async function fixture() {
    const driver = await db.getRepository(User).save({ firstName: 'Synthetic', lastName: 'Driver' });
    const passenger = await db.getRepository(User).save({ firstName: 'Synthetic', lastName: 'Passenger' });
    const trip = await db.getRepository(Trip).save({ driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B',
      departureDate: new Date(), totalSeats: 4, availableSeats: 2, pricePerSeat: 10000, status: TripStatus.ACTIVE,
      departurePoint: point(), arrivalPoint: point(15.4, -4.4), currentLocation: point() });
    const booking = await db.getRepository(Booking).save({ tripId: trip.id, passengerId: passenger.id, numberOfSeats: 1,
      status: BookingStatus.ACCEPTED, pickedUp: true, paymentAmount: 10000, grossPaymentAmount: 10000,
      paymentStatus: BookingPaymentStatus.PENDING });
    const change = await db.getRepository(BookingDestinationChange).save({ bookingId: booking.id, tripId: trip.id,
      driverId: driver.id, passengerId: passenger.id, status: BookingDestinationChangeStatus.REJECTED,
      previousDestinationPoint: point(15.4, -4.4), proposedDestination: 'New destination', proposedDestinationPoint: point(15.5, -4.5),
      quoteLocation: point(), quoteLocationUpdatedAt: new Date(), previousGrossAmount: 10000, previousPassengerAmount: 10000,
      proposedGrossAmount: 12000, proposedPassengerAmount: 12000, proposedSubsidyAmount: 0, pricePerKilometer: 1000,
      originalRouteMeters: 10000, travelledRouteMeters: 2000, oldRemainingRouteMeters: 8000, newRemainingRouteMeters: 10000,
      proposedRouteMeters: 12000, expiresAt: new Date() });
    // Routes are deterministic, payments/network are never invoked by this fixture.
    const bookings: BookingsService = Object.assign(Object.create(BookingsService.prototype), {
      dataSource: db, bookingRepository: db.getRepository(Booking), passengerTripInterruptionRepository: db.getRepository(PassengerTripInterruptionRequest),
      previewPassengerInterruptionFare: jest.fn(async () => ({ ...calculateInterruptionFare(10000, 10000, 10000, 2000),
        bookingId: booking.id, prepaidAmount: 0, isEstimate: true })),
      invalidateManualRideCaches: jest.fn(), invalidateBookingCaches: jest.fn(), notifyPassengerAboutPassengerInterruptionDecision: jest.fn(),
      settleDriverInterruptionFare: jest.fn(), findOne: id => db.getRepository(Booking).findOneByOrFail({ id }),
    });
    const service = new DestinationRecoveryService(db, bookings);
    const dto = { changeId: change.id, mode: 'passenger_exit' as const, coordinates: { latitude: -4.32, longitude: 15.3 },
      observedAt: new Date().toISOString(), safelyExited: true, confirmedPassengerAmount: 2000 };
    const readBooking = () => db.getRepository(Booking).findOneByOrFail({ id: booking.id });
    const create = (recoveryId: string, patch: object = {}) => db.transaction(manager => saveDestinationRecoveryRequest(manager, passenger.id,
      { destinationRecoveryId: recoveryId, immediateDispatch: true, pickupObservedAt: new Date().toISOString(), ...patch } as never,
      db.getRepository(TripRequest).create({ passengerId: passenger.id, departureLocation: 'Current point', arrivalLocation: 'New destination',
        departurePoint: point(), arrivalPoint: change.proposedDestinationPoint, departureDateMin: new Date(Date.now() + 30000),
        departureDateMax: new Date(Date.now() + 600000), immediateDispatch: true, numberOfSeats: 1 })));
    return { service, bookings, booking, driver, passenger, trip, change, dto, readBooking, create };
  }

  it('commits one safe exit, keeps the debt and excludes the old driver from exactly one replacement', async () => {
    const f = await fixture();
    const [a, b] = await Promise.all([f.service.choose(f.booking.id, f.passenger.id, f.dto), f.service.choose(f.booking.id, f.passenger.id, f.dto)]);
    expect(a.recoveryId).toBe(b.recoveryId); expect(a.canSearch).toBe(true);
    const booking = await f.readBooking();
    expect(booking).toMatchObject({ status: 'completed', droppedOff: false, droppedOffConfirmedByPassenger: true, paymentStatus: 'pending' });
    expect(Number(booking.paymentAmount)).toBe(2000); expect(booking.paidAt).toBeNull();
    expect((await db.getRepository(Trip).findOneByOrFail({ id: f.trip.id })).status).toBe('ongoing');
    expect(f.bookings.settleDriverInterruptionFare).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([f.create(a.recoveryId!), f.create(a.recoveryId!)]);
    expect(first.id).toBe(second.id);
    expect(await db.getRepository(TripRequest).countBy({ passengerId: f.passenger.id })).toBe(1);
    const exclusions = await db.query('SELECT * FROM trip_request_driver_refusals WHERE "requestId" = $1', [first.id]);
    expect(exclusions).toHaveLength(1); expect(exclusions[0].driverId).toBe(f.driver.id);
    const events = await db.query('SELECT * FROM notifications WHERE "eventKey" = $1', [`destination-recovery:${f.change.id}:passenger_exit`]);
    expect(events).toHaveLength(1);
  });
  it('normal stop waits for driver confirmation then payment, without paying automatically', async () => {
    const f = await fixture();
    const state = await f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' });
    expect(state.canSearch).toBe(false); expect((await f.readBooking()).status).toBe('accepted');
    await expect(f.create(state.recoveryId!)).rejects.toThrow('règlement');
    await f.bookings.confirmPassengerTripInterruption(f.booking.id, f.driver.id);
    expect((await f.service.read(f.booking.id, f.passenger.id)).canSearch).toBe(false);
    // Fixture payment state only: no wallet/provider action.
    await db.getRepository(Booking).update(f.booking.id, { paymentStatus: BookingPaymentStatus.SUCCEEDED });
    expect((await f.service.read(f.booking.id, f.passenger.id)).canSearch).toBe(true);
    expect((await f.create(state.recoveryId!)).id).toBeTruthy();
  });
  it('simultaneous driver confirmation and passenger exit never overwrite a completed fare', async () => {
    const f = await fixture(); await f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' });
    await Promise.allSettled([f.service.choose(f.booking.id, f.passenger.id, f.dto), f.bookings.confirmPassengerTripInterruption(f.booking.id, f.driver.id)]);
    const booking = await f.readBooking(); expect(booking.status).toBe('completed'); expect(Number(booking.paymentAmount)).toBe(2000);
    const stops = await db.getRepository(PassengerTripInterruptionRequest).findBy({ bookingId: f.booking.id });
    expect(stops).toHaveLength(1); expect(stops[0].status).toBe('completed');
    expect(Boolean(stops[0].confirmedByDriverId)).toBe(booking.droppedOff);
  });
  it('cash collection unlocks a normal stop without creating an electronic payment', async () => {
    const f = await fixture();
    const state = await f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' });
    await f.bookings.confirmPassengerTripInterruption(f.booking.id, f.driver.id);
    // Test fixture only, no collection or wallet/provider invocation.
    await db.getRepository(Booking).update(f.booking.id, { paymentMode: 'cash', paymentStatus: BookingPaymentStatus.NOT_REQUIRED });
    // cashReceivedAt is update:false: only an explicit receipt command may write it in production.
    await db.query('UPDATE bookings SET "cashReceivedAt" = now() WHERE id = $1', [f.booking.id]);
    const next = await f.service.read(f.booking.id, f.passenger.id);
    expect(next.canSearch).toBe(true); expect(next.amountDue).toBe(0);
    expect((await f.readBooking()).paidAt).toBeNull();
    expect((await f.create(state.recoveryId!)).id).toBeTruthy();
  });
  it.each([true, false])('can link an existing ordinary descent without rewriting it (paid: %s)', async paid => {
    const f = await fixture();
    await db.getRepository(Booking).update(f.booking.id, { status: BookingStatus.COMPLETED, droppedOff: true,
      paymentMode: 'cash', paymentStatus: BookingPaymentStatus.NOT_REQUIRED });
    if (paid) await db.query('UPDATE bookings SET "cashReceivedAt" = now() WHERE id = $1', [f.booking.id]);
    await db.getRepository(Trip).update(f.trip.id, { status: TripStatus.COMPLETED });
    const before = await f.readBooking();
    const [first, second] = await Promise.all([f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' }),
      f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' })]);
    expect(first.recoveryId).toBe(second.recoveryId); expect(first.canSearch).toBe(paid);
    expect(first.amountDue).toBe(paid ? 0 : 10000); expect(await f.readBooking()).toEqual(before);
    expect(await db.getRepository(DestinationRecovery).countBy({ bookingId: f.booking.id })).toBe(1);
    expect(await db.getRepository(PassengerTripInterruptionRequest).countBy({ bookingId: f.booking.id })).toBe(0);
    expect(f.bookings.previewPassengerInterruptionFare).not.toHaveBeenCalled();
    expect(f.bookings.settleDriverInterruptionFare).not.toHaveBeenCalled();
    expect(await db.query('SELECT id FROM notifications WHERE "eventKey" = $1', [`destination-recovery:${f.change.id}:driver_stop`])).toHaveLength(0);
    if (paid) {
      const [a, b] = await Promise.all([f.create(first.recoveryId!), f.create(first.recoveryId!)]);
      expect(a.id).toBe(b.id);
      const exclusions = await db.query('SELECT "driverId" FROM trip_request_driver_refusals WHERE "requestId" = $1', [a.id]);
      expect(exclusions).toEqual([{ driverId: f.driver.id }]);
    } else await expect(f.create(first.recoveryId!)).rejects.toThrow('règlement');
  });
  it.each(['unsafe', 'stale', 'fare_changed', 'waiting', 'provider_pending', 'wrong_owner', 'not_rejected'])('rejects %s without recording a descent', async condition => {
    const f = await fixture(); let passengerId = f.passenger.id;
    if (condition === 'unsafe') f.dto.safelyExited = false;
    if (condition === 'stale') f.dto.observedAt = new Date(Date.now() - 61000).toISOString();
    if (condition === 'fare_changed') f.dto.confirmedPassengerAmount = 1;
    if (condition === 'waiting') await db.query('UPDATE bookings SET "activeStopStartedAt" = now() WHERE id = $1', [f.booking.id]);
    if (condition === 'provider_pending') {
      const payment = await db.getRepository(PaymentTransaction).save({ userId: f.passenger.id, method: PaymentMethod.MOBILE_MONEY,
        amount: 10000, currency: 'CDF', reference: f.booking.id });
      await db.getRepository(Booking).update(f.booking.id, { paymentTransactionId: payment.id, paymentStatus: BookingPaymentStatus.INITIATED });
    }
    if (condition === 'wrong_owner') passengerId = f.driver.id;
    if (condition === 'not_rejected') await db.getRepository(BookingDestinationChange).update(f.change.id, { status: BookingDestinationChangeStatus.ACCEPTED });
    await expect(f.service.choose(f.booking.id, passengerId, f.dto)).rejects.toThrow();
    expect((await f.readBooking()).status).toBe('accepted');
    expect(await db.getRepository(DestinationRecovery).countBy({ bookingId: f.booking.id })).toBe(0);
  });
  it('cannot target the old driver or use a stale pickup even after exit', async () => {
    const f = await fixture(); const state = await f.service.choose(f.booking.id, f.passenger.id, f.dto);
    await expect(f.create(state.recoveryId!, { targetDriverId: f.driver.id })).rejects.toThrow();
    await expect(f.create(state.recoveryId!, { pickupObservedAt: new Date(Date.now() - 61000).toISOString() })).rejects.toThrow();
    expect(await db.getRepository(TripRequest).countBy({ passengerId: f.passenger.id })).toBe(0);
  });
  it.each(['reject', 'cancel'])('a concurrent %s never overwrites the committed exit', async decision => {
    const f = await fixture(); await f.service.choose(f.booking.id, f.passenger.id, { ...f.dto, mode: 'driver_stop' });
    await Promise.allSettled([f.service.choose(f.booking.id, f.passenger.id, f.dto), decision === 'reject'
      ? f.bookings.rejectPassengerTripInterruption(f.booking.id, f.driver.id)
      : f.bookings.cancelPassengerTripInterruption(f.booking.id, f.passenger.id)]);
    const stops = await db.getRepository(PassengerTripInterruptionRequest).findBy({ bookingId: f.booking.id });
    expect((await f.readBooking()).status).toBe('completed');
    expect(stops.filter(stop => stop.status === 'completed')).toHaveLength(1);
  });
});
