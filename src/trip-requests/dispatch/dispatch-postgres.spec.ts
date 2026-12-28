import { selectTripHistory } from '../../trips/trip-history';
import { DriverApproachDispatch1780000153000 } from '../../database/migrations/1780000153000-DriverApproachDispatch';
import { RequestResponsePhases1780000098000 } from '../../database/migrations/1780000098000-RequestResponsePhases';
import { ReceiptResponseWindow1780000110000 } from '../../database/migrations/1780000110000-ReceiptResponseWindow';
import { driverSchedulePostgresTests } from '../../../test/driver-schedule-postgres';
import { driverChoiceRecommendationTests } from '../../../test/driver-choice-recommendations-postgres';
import { dispatchAcceptancePostgresTests } from '../../../test/dispatch-acceptance-postgres';
import { driverScheduleConflictPostgresTests } from '../../../test/driver-schedule-conflict-postgres';
import { driverAlertLocationPostgresTests } from '../../../test/driver-alert-location-postgres';
import { homeDiscoveryPostgresTests } from '../../../test/home-discovery-postgres';
import { nonPremiumSubscriptions } from '../../../test/non-premium-subscriptions';
import { counterOfferPostgresTests } from '../../../test/counter-offer-postgres';
import { tripUpdateSchedulePostgresTests } from '../../../test/trip-update-schedule-postgres';
import { SequentialRequestQueue1780000097000 } from '../../database/migrations/1780000097000-SequentialRequestQueue';
import { findDriverChoices, validateTargetDriver } from '../driver-choices';
import { assertRequestDriverProximity } from '../request-proximity';
import { sequentialCandidates, lockNextQueuedCandidate } from './sequential-candidates';
import { Booking, BookingStatus } from '../../bookings/entities/booking.entity';
import { BookingResponseInterceptor } from '../../bookings/booking-response.interceptor';
import { readPassengerTrackingBooking } from '../../tracking/read-tracking-location';
import { GuestBookings1780000176000 } from '../../database/migrations/1780000176000-GuestBookings';
import { GuestTripRequests1780000175000 } from '../../database/migrations/1780000175000-GuestTripRequests';
import { PICKUP_SUMMARY_SQL } from '../request-pickup-summary';
import { guestRecord, assertGuestIdentity } from '../guest-passenger';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { requestSearchMap } from '../request-search-map';
import { TargetTripRequestDriver1780000096000 } from '../../database/migrations/1780000096000-TargetTripRequestDriver';
import { SharedTripOffersService } from '../shared-trip-offers.service';
import { prepareNearbyRequestRinging } from '../../notifications/nearby-request-cooldown';
import { declineRequestForDriver } from '../request-refusal';
import { RememberDriverRequestRefusals1780000095000 } from '../../database/migrations/1780000095000-RememberDriverRequestRefusals';
import { createServer as createHttpServer } from 'node:http';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { DriverDispatchController } from './dispatch.controller';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import supertest from 'supertest';
import { RideDeliveryRecovery1780000094000 } from '../../database/migrations/1780000094000-RideDeliveryRecovery';
import { recoverUnacknowledgedRides } from '../../notifications/recover-unacknowledged-ride';
import { execFileSync } from 'node:child_process';
import { postgresTestServerOptions } from '../../../test/postgres-test-options';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { typeOrmEntities } from '../../database/entities';
import { AddDriverDispatch1780000048000 } from '../../database/migrations/1780000048000-AddDriverDispatch';
import { BroadcastDriverRequests1780000074000 } from '../../database/migrations/1780000074000-BroadcastDriverRequests';
import { RetainDriverLastLocation1780000076000 } from '../../database/migrations/1780000076000-RetainDriverLastLocation';
import { NearbyRequestRingingCooldown1780000087000 } from '../../database/migrations/1780000087000-NearbyRequestRingingCooldown';
import { DispatchDeliveryResilience1780000088000 } from '../../database/migrations/1780000088000-DispatchDeliveryResilience';
import { enqueueStaleLocationReminders, isStaleLocationReminderDeliverable } from './stale-location-reminder';
import { IndexNearbyRequestAlerts1780000066000 } from '../../database/migrations/1780000066000-IndexNearbyRequestAlerts';
import { DriverDispatchService } from './dispatch.service';
import { dispatchResponseAdmission } from './dispatch-response-admission';
import { User, UserRole, UserStatus } from '../../users/entities/user.entity';
import { KycDocument, KycStatus } from '../../users/entities/kyc-document.entity';
import { Vehicle, VehicleType } from '../../vehicles/entities/vehicle.entity';
import { TripRequest, TripRequestStatus } from '../entities/trip-request.entity';
import { DriverOffer } from '../entities/driver-offer.entity';
import { TripRequestsService } from '../trip-requests.service';
import { TripRequestsController } from '../trip-requests.controller';
import { boundedInteger, dispatchOfferIsActionable } from './dispatch-policy';
import { NotificationService } from '../../notifications/notifications.service';
import { Notification } from '../../notifications/entities/notification.entity';
import { RideAlertChanges } from '../../notifications/ride-alert-changes';
import { RideNotificationReceipts1780000093000 } from '../../database/migrations/1780000093000-RideNotificationReceipts';
import { recordRideNotificationReceipt } from '../../notifications/ride-notification-receipt';
import { ownPushClaim, renewPushClaim, saveNotificationResult } from '../../notifications/notification-push-claim';
import { NotificationStatus } from '../../notifications/entities/notification.entity';
import { claimRideRealtimeNotifications, claimRideRealtimeBatch } from '../../notifications/ride-realtime-delivery';

describe('dispatch policy', () => {
  it.each([undefined, '30', '59', '60', '90', '120', '121'])(
    'keeps a response window of at least 60 seconds without extending an existing offer (%s)', value => {
      const service = new DriverDispatchService({} as any, { get: () => value } as any, {} as any);
      expect(service['responseSeconds']).toBe(value === '90' ? 90 : value === '120' ? 120 : 60);
      expect(dispatchOfferIsActionable('pending', new Date(1000), 'pending', 1000)).toBe(false);
    });
  it.each([undefined, '60', '180', '300', '600', '900', '901'])(
    'keeps a presence window compatible with the 3-minute heartbeat (%s)', value => {
      const service = new DriverDispatchService({} as any,
        { get: () => value } as any, {} as any);
      expect(service['positionSeconds']).toBe(value === '600' ? 600 : value === '900' ? 900 : 300);
    });
  it('bounds configuration and treats the exact deadline as expired', () => {
    expect(boundedInteger(undefined, 30, 10, 120)).toBe(30);
    expect(boundedInteger('0', 30, 10, 120)).toBe(30);
    expect(boundedInteger('45', 30, 10, 120)).toBe(45);
    expect(dispatchOfferIsActionable('pending', new Date(1000), 'pending', 1000)).toBe(false);
    expect(dispatchOfferIsActionable('pending', new Date(1001), 'pending', 1000)).toBe(true);
    expect(dispatchOfferIsActionable('pending', new Date(1001), 'cancelled', 1000)).toBe(false);
  });
});

// Disposable loopback cluster ONLY. Never reads .env or accepts an application DB URL.
const pgBin = process.env.DISPATCH_TEST_POSTGRES_BIN;
(pgBin ? describe : describe.skip)('dispatch on real PostgreSQL/PostGIS', () => {
  let directory: string, started = false, source: DataSource, service: DriverDispatchService;
  let dispatchCycles: jest.SpyInstance<Promise<void>, []>;
  const notifications = { dispatchTransactionalNotifications: jest.fn().mockResolvedValue(undefined),
    dispatchUrgentNotifications: jest.fn().mockResolvedValue(undefined) };
  const waitForDispatchCycles = async () => {
    // Drain explicit concurrent cycles before destroying their fixtures.
    // respond() now commits the successor inline and no longer detaches tick().
    const results = await Promise.allSettled((dispatchCycles?.mock.results ?? [])
      .filter(result => result.type === 'return').map(result => result.value));
    dispatchCycles?.mockClear();
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
  };
  const executable = (name: string) => join(pgBin!, process.platform === 'win32' ? `${name}.exe` : name);
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), 'zwanga-dispatch-test-'));
    // Disposable cluster preparation can exceed 30 s on Windows under local load.
    // This is not a request-latency assertion and changes no dispatch deadline.
    execFileSync(executable('initdb'), ['-D', directory, '-U', 'dispatch_test', '-A', 'trust', '--no-locale', '-E', 'UTF8'], { windowsHide: true, stdio: 'pipe', timeout: 120000 });
    const port = await new Promise<number>(done => {
      const server = createServer(); server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as { port: number }).port;
        server.close(() => done(port));
      });
    });
    try {
      execFileSync(executable('pg_ctl'), ['-D', directory, '-l', join(directory, 'postgres.log'), '-o', postgresTestServerOptions(port), '-w', 'start'], { windowsHide: true, stdio: 'ignore', timeout: 30000 });
    } catch {
      const log = join(directory, 'postgres.log');
      throw new Error(`Disposable PostgreSQL failed to start: ${existsSync(log) ? readFileSync(log, 'utf8') : 'no server log'}`);
    }
    started = true;
    source = new DataSource({ type: 'postgres', host: '127.0.0.1', port, username: 'dispatch_test', database: 'postgres', entities: typeOrmEntities, synchronize: false });
    await source.initialize();
    await source.query('CREATE EXTENSION IF NOT EXISTS postgis');
    await source.synchronize();
    await source.query('ALTER TABLE trip_requests DROP COLUMN "targetDriverId"');
    await source.query('ALTER TABLE trip_requests DROP COLUMN "immediateDispatch", DROP COLUMN "sequentialDispatch"');
    const runner = source.createQueryRunner();
    try {
      await new TargetTripRequestDriver1780000096000().up(runner);
      await new AddDriverDispatch1780000048000().up(runner);
      await new DriverApproachDispatch1780000153000().up(runner);
      await new BroadcastDriverRequests1780000074000().up(runner);
      await new RetainDriverLastLocation1780000076000().up(runner);
      await new NearbyRequestRingingCooldown1780000087000().up(runner);
      await new RememberDriverRequestRefusals1780000095000().up(runner);
      await new DispatchDeliveryResilience1780000088000().up(runner);
      await new SequentialRequestQueue1780000097000().up(runner);
      await new RequestResponsePhases1780000098000().up(runner);
      await source.transaction(manager => new ReceiptResponseWindow1780000110000().up(manager.queryRunner!));
    } finally { await runner.release(); }
    service = new DriverDispatchService(source, new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }),
      notifications as never);
    dispatchCycles = jest.spyOn(service, 'tick');
  }, 180000);
  beforeEach(async () => {
    await waitForDispatchCycles();
    await source.query('TRUNCATE users CASCADE');
    notifications.dispatchUrgentNotifications.mockClear();
  }, 30000); // Windows/PostGIS fixture cleanup is not an application latency assertion.
  afterEach(waitForDispatchCycles, 30000);
  afterAll(async () => {
    try {
      try { await waitForDispatchCycles(); }
      finally { if (source?.isInitialized) await source.destroy(); }
    }
    finally {
      dispatchCycles?.mockRestore();
      if (started || (directory && existsSync(join(directory, 'postmaster.pid')))) {
        // Windows can spend minutes fsyncing this disposable, frequently
        // truncated schema. Wait for a confirmed shutdown before removing it;
        // this budget does not change any application/test latency assertion.
        const shutdownSeconds = process.platform === 'win32' ? 240 : 30;
        execFileSync(executable('pg_ctl'), ['-D', directory, '-m', 'fast', '-t', String(shutdownSeconds), '-w', 'stop'],
          { windowsHide: true, stdio: 'pipe', timeout: (shutdownSeconds + 5) * 1000 });
      }
      if (directory && resolve(directory).startsWith(resolve(tmpdir()) + sep) && directory.includes('zwanga-dispatch-test-'))
        rmSync(directory, { recursive: true, force: true });
    }
  });
  const passenger = () => source.getRepository(User).save({ firstName: 'Test', lastName: 'Passager' });
  const driver = async (longitude = 15.31, type = VehicleType.CAR, seats = 4) => {
    const user = await source.getRepository(User).save({ firstName: 'Test', lastName: 'Conducteur',
      role: UserRole.DRIVER, status: UserStatus.ACTIVE, isDriver: true, fcmToken: `fixture-${randomUUID()}` });
    await source.getRepository(KycDocument).save({ userId: user.id, status: KycStatus.APPROVED });
    const vehicle = await source.getRepository(Vehicle).save({ ownerId: user.id, brand: 'Test', model: 'Test', color: 'Test', licensePlate: randomUUID(), type });
    await service.registerNotifications(user.id);
    const presence = await service.setPresence(user.id, { available: true, vehicleId: vehicle.id, seats, latitude: -4.3, longitude });
      const leaseId = presence.presence?.leaseId;
      if (!leaseId) throw new Error('Expected an active driver lease');
      return { user, vehicle, presence, leaseId };
  };
  const request = async (immediateDispatch = true, seats = 1) => {
    const user = await passenger();
    return source.getRepository(TripRequest).save({ passengerId: user.id, immediateDispatch,
      departureLocation: 'Départ de test', arrivalLocation: 'Arrivée de test',
      departurePoint: { type: 'Point', coordinates: [15.31, -4.3] }, arrivalPoint: { type: 'Point', coordinates: [15.32, -4.3] },
      departureDateMin: new Date(Date.now() + 1000), departureDateMax: new Date(Date.now() + 2400000),
      numberOfSeats: seats, maxPricePerSeat: 2500, vehicleType: VehicleType.CAR });
  };
  const offers = (requestId: string) => source.query('SELECT * FROM trip_request_dispatch_offers WHERE "requestId" = $1 ORDER BY "createdAt"', [requestId]);
    it.each([true, false])(
      'two devices cannot disable discovery during active and paused trips, even without presence (%s)',
      async (hasPresence) => {
        const d = await driver(),
          id = d.user.id;
        if (!hasPresence)
          await source.query(
            'DELETE FROM driver_dispatch_presence WHERE "driverId"=$1',
            [id],
          );
        const trip = await source.getRepository(Trip).save({
          driverId: id,
          vehicleId: d.vehicle.id,
          status: TripStatus.ACTIVE,
          startedAt: new Date(),
          departureLocation: 'A',
          arrivalLocation: 'B',
          departureDate: new Date(),
          availableSeats: 2,
          totalSeats: 4,
          pricePerSeat: 1000,
          currentLocation: { type: 'Point', coordinates: [15.31, -4.3] },
          lastLocationUpdateAt: new Date(),
        });
        await source.getRepository(Booking).save({ tripId: trip.id, passengerId: (await passenger()).id,
          numberOfSeats: 1, status: BookingStatus.ACCEPTED });
        const offline = () => service.setPresence(id, { available: false });
        const refused = { response: { code: 'ACTIVE_TRIP_REQUIRES_FINISH' } };
        await Promise.all([
          expect(offline()).rejects.toMatchObject(refused),
          expect(offline()).rejects.toMatchObject(refused),
        ]);
        expect(await service.status(id)).toMatchObject({
          activeTripId: trip.id,
          driverOnline: hasPresence,
          available: false,
        });
        const fix = {
          latitude: -4.3,
          longitude: 15.31,
          accuracy: 15,
          recordedAt: new Date().toISOString(),
        };
        await service.recordPosition(id, fix, false, true);
        await expect(
          service.recordPosition(id, fix, true),
        ).rejects.toMatchObject({ status: 409 });
        expect(
          await source.getRepository(Trip).findOneByOrFail({ id: trip.id }),
        ).toMatchObject({
          status: TripStatus.ACTIVE,
          currentLocation: trip.currentLocation,
        });
        await source.getRepository(Trip).update(trip.id, {
          status: TripStatus.PENDING,
          departureDate: new Date(Date.now() - 6 * 3600000),
        });
        const history = () =>
          selectTripHistory(source.getRepository(Trip), id, {});
        expect((await history()).ids).not.toContain(trip.id);
        await expect(
          service.setPresence(id, { available: false }),
        ).rejects.toMatchObject({ status: 409 });
        await expect(
          service.setPresence(id, {
            available: true,
            vehicleId: d.vehicle.id,
            seats: 1,
            longitude: fix.longitude,
            latitude: fix.latitude,
          }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await service.status(id)).toMatchObject({
          activeTripId: trip.id,
          driverOnline: hasPresence,
          available: false,
        });
        await source
          .getRepository(Trip)
          .update(trip.id, { status: TripStatus.COMPLETED });
        expect((await history()).ids).toContain(trip.id);
        await expect(offline()).resolves.toMatchObject({
          activeTripId: null,
          driverOnline: false,
        });
        await service.recordPosition(id, fix, true);
        expect(await service.status(id)).toMatchObject({ driverOnline: true });
      },
    );

    it('a second session trying to go offline rechecks an in-flight start after the driver lock commits', async () => {
      const { user, vehicle } = await driver();
      const trip = await source.getRepository(Trip).save({
        driverId: user.id,
        vehicleId: vehicle.id,
        status: TripStatus.PENDING,
        departureLocation: 'A',
        arrivalLocation: 'B',
        departureDate: new Date(),
        totalSeats: 3,
        availableSeats: 2,
        pricePerSeat: 1000,
      });
      await source.getRepository(Booking).save({ tripId: trip.id, passengerId: (await passenger()).id,
        numberOfSeats: 1, status: BookingStatus.ACCEPTED });
      const start = source.createQueryRunner();
      await start.connect();
      await start.startTransaction();
      try {
        await start.manager.query(
          'SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE',
          [user.id],
        );
        await start.manager.getRepository(Trip).update(trip.id, {
          status: TripStatus.ACTIVE,
          startedAt: new Date(),
        });
        const attempt = service
          .setPresence(user.id, { available: false })
          .catch((e: unknown) => e);
        // The second connection must queue on the driver's row, not see an old snapshot.
        let blocked = false;
        const deadline = Date.now() + 1500;
        while (!blocked && Date.now() < deadline) {
          const [row] = await start.manager.query<{ waiting: boolean }[]>(
            'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting',
          );
          blocked = row.waiting;
          if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await start.commitTransaction();
        expect(await attempt).toMatchObject({
          response: { code: 'ACTIVE_TRIP_REQUIRES_FINISH' },
        });
        expect(blocked).toBe(true);
        expect(await service.status(user.id)).toMatchObject({
          activeTripId: trip.id,
          driverOnline: true,
        });
      } finally {
        if (start.isTransactionActive) await start.rollbackTransaction();
        await start.release();
      }
    });

  it('availability ignores old pauses and empty publications and allows both explicit changes', async () => {
    const { user, vehicle } = await driver();
    const trips = source.getRepository(Trip);
    const bookings = source.getRepository(Booking);
    const old = new Date(Date.now() - 48 * 3600000);
    const base = { driverId: user.id, vehicleId: vehicle.id, departureLocation: 'A', arrivalLocation: 'B',
      departureDate: old, totalSeats: 4, availableSeats: 4, pricePerSeat: 1000 };
    const paused = await trips.save({ ...base, status: TripStatus.PENDING, startedAt: old, updatedAt: old });
    const later = await trips.save({ ...base, status: TripStatus.PENDING, departureDate: new Date(Date.now() + 72 * 3600000) });
    const booking = await bookings.save({ tripId: paused.id, passengerId: (await passenger()).id,
      numberOfSeats: 1, status: BookingStatus.ACCEPTED });
    expect(await service.status(user.id)).toMatchObject({ activeTripId: null, available: true });
    await expect(service.setPresence(user.id, { available: false })).resolves.toMatchObject({ driverOnline: false });
    await expect(service.recordPosition(user.id, { latitude: -4.3, longitude: 15.31, accuracy: 10,
      recordedAt: new Date().toISOString() }, true)).resolves.toMatchObject({ activeTripId: null, driverOnline: true, available: true });
    await bookings.update(booking.id, { pickedUp: true });
    expect(await service.status(user.id)).toMatchObject({ activeTripId: paused.id });
    await bookings.update(booking.id, { droppedOff: true });
    await trips.update(later.id, { status: TripStatus.ACTIVE, startedAt: new Date() });
    expect(await service.status(user.id)).toMatchObject({ activeTripId: null });
    await expect(service.setPresence(user.id, { available: false })).resolves.toMatchObject({ driverOnline: false });
    expect((await trips.findOneByOrFail({ id: later.id })).status).toBe(TripStatus.ACTIVE);
  });

  it('an empty pause frees a matching slot on the passenger map and in dispatch without changing online consent', async () => {
    const { user, vehicle } = await driver(), wanted = await request(false);
    const trip = await source.getRepository(Trip).save({ driverId: user.id, vehicleId: vehicle.id,
      departureLocation: 'A', arrivalLocation: 'B', status: TripStatus.PENDING,
      departureDate: new Date(), startedAt: new Date(), totalSeats: 3, availableSeats: 3, pricePerSeat: 1000 });
    const map = () => requestSearchMap(source.manager, wanted.passengerId, wanted.id);
    expect((await map()).total).toBe(1);
    expect((await sequentialCandidates(source.manager, wanted)).map(c => c.driverId)).toContain(user.id);
    const active = await source.getRepository(Booking).save({ tripId: trip.id, passengerId: (await passenger()).id,
      numberOfSeats: 1, status: BookingStatus.ACCEPTED });
    expect((await map()).total).toBe(0);
    expect(await sequentialCandidates(source.manager, wanted)).toHaveLength(0);
    await source.getRepository(Booking).update(active.id, { status: BookingStatus.CANCELLED });
    expect((await map()).total).toBe(1);
    await service.setPresence(user.id, { available: false });
    expect((await map()).total).toBe(0);
  });

  it('availability protects a linked passenger then releases only after the last live booking exits', async () => {
    const { user, vehicle } = await driver(), r = await request(false);
    const trips = source.getRepository(Trip), bookings = source.getRepository(Booking);
    const trip = await trips.save({ driverId: user.id, vehicleId: vehicle.id, departureLocation: 'A', arrivalLocation: 'B',
      departureDate: new Date(), totalSeats: 4, availableSeats: 2, pricePerSeat: 1000, tripRequestId: r.id,
      status: TripStatus.ACTIVE, startedAt: new Date() });
    await source.getRepository(TripRequest).update(r.id, { selectedDriverId: user.id,
      status: TripRequestStatus.DRIVER_SELECTED, tripId: trip.id });
    const locked = async () => (await service.status(user.id)).activeTripId;
    expect(await locked()).toBe(trip.id);
    const first = await bookings.save({ tripId: trip.id, passengerId: r.passengerId,
      numberOfSeats: 1, status: BookingStatus.ACCEPTED, pickedUp: true });
    const last = await bookings.save({ tripId: trip.id, passengerId: (await passenger()).id,
      numberOfSeats: 1, status: BookingStatus.BOARDING_UNCERTAIN });
    await bookings.update(first.id, { droppedOffAt: new Date() });
    expect(await locked()).toBe(trip.id);
    for (const status of [BookingStatus.CANCELLED, BookingStatus.EXPIRED, BookingStatus.REJECTED,
      BookingStatus.NO_SHOW, BookingStatus.COMPLETED, BookingStatus.PENDING]) {
      await bookings.update(last.id, { status });
      expect(await locked()).toBeNull();
    }
    await bookings.update(last.id, { status: BookingStatus.ACCEPTED });
    expect(await locked()).toBe(trip.id);
    await bookings.update(last.id, { droppedOffConfirmedByPassenger: true });
    expect(await locked()).toBeNull();
    await bookings.update(last.id, { droppedOffConfirmedByPassenger: false });
    await trips.update(trip.id, { status: TripStatus.EXPIRED });
    expect(await locked()).toBeNull();
  });

  driverSchedulePostgresTests(() => ({ source, driver, request }));
  dispatchAcceptancePostgresTests(() => ({ source, service, driver, request, offers }));
  driverScheduleConflictPostgresTests(() => ({ source, driver, request }));
  driverAlertLocationPostgresTests(() => ({ source, service, driver, request, offers }));
  tripUpdateSchedulePostgresTests(() => ({ source, driver, request }));

  it('does not let 30 requests without pickup points or a missing immediate price starve a valid request', async () => {
    await driver();
    const bad = await request();
    await source.getRepository(TripRequest).update(bad.id, { departurePoint: null });
    await source.getRepository(TripRequest).save(Array.from({ length: 29 }, () => ({ ...bad, id: randomUUID(), departurePoint: null })));
    const unpriced = await request();
    await source.getRepository(TripRequest).update(unpriced.id, { maxPricePerSeat: null });
    const valid = await request();
    await service.tick();
    expect(await offers(valid.id)).toHaveLength(1);
    expect(await offers(unpriced.id)).toHaveLength(0);
    expect(await source.query('SELECT * FROM trip_request_dispatch_offers')).toHaveLength(1);
  });

  it('realtime recovers a dead worker lease and deduplicates replicas without waiting for push', async () => {
    await driver(); const r = await request(); await service.tick();
    const batch = await claimRideRealtimeBatch(source.manager);
    const id = batch[0].id;
    expect(batch[0].id).toBeDefined();
    expect(batch[0].data?.tripRequestId).toBe(r.id);
    expect(batch[0].createdAt).toBeInstanceOf(Date);
    expect(await claimRideRealtimeNotifications(source.manager)).toHaveLength(0);
    await source.query(`UPDATE ride_realtime_deliveries SET "attemptedAt" = now() - interval '6 seconds'`);
    const publish = jest.fn().mockReturnValue(true);
    const create = () => new NotificationService(new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }),
      source.getRepository(Notification), source.getRepository(User), source.getRepository(TripRequest),
      { isBound: () => true, publish } as any);
    const workers = [create(), create()];
    workers.forEach(worker => { worker['urgentWorkers'] = 5; });
    await Promise.all(workers.map(worker => worker.dispatchRealtimeNotifications()));
    expect(publish).toHaveBeenCalledTimes(1);
    expect((await source.getRepository(Notification).findOneByOrFail({ id })).status).toBe('pending');
    expect((await source.query('SELECT * FROM ride_realtime_deliveries'))[0].completedAt).not.toBeNull();
  });

  it('reverts and reapplies resilience migration without losing requests or notifications', async () => {
    await driver(); const r = await request(); await service.tick();
    const migration = new DispatchDeliveryResilience1780000088000();
    const runner = source.createQueryRunner();
    try {
      await migration.down(runner); await migration.up(runner);
      expect(await offers(r.id)).toHaveLength(1);
      expect(await source.getRepository(Notification).count()).toBe(1);
    } finally { await runner.release(); }
  });

  it('excludes drivers reserved after the candidate statement snapshot', async () => {
    const closest = await driver(15.31), successor = await driver(15.311);
    const first = await request(), second = await request();
    const runner = source.createQueryRunner();
    let competing: Promise<void> | undefined;
    let candidateReads = 0;
    await runner.connect(); await runner.startTransaction();
    try {
      await runner.query('SELECT pg_advisory_xact_lock(782341)');
      competing = source.transaction(async manager => {
        const original = manager.query.bind(manager);
        // Acquire a statement snapshot, then wait before scanning candidates.
        // A different transaction commits the nearest driver's reservation meanwhile.
        manager.query = ((sql: string, params?: any[]) => {
          if (sql.startsWith('WITH candidates AS MATERIALIZED (')) {
            candidateReads++;
            sql = sql.replace('WITH candidates AS MATERIALIZED (',
                'WITH gate AS MATERIALIZED (SELECT pg_advisory_xact_lock(782341)), candidates AS MATERIALIZED (')
              .replace('FROM driver_dispatch_presence p', 'FROM driver_dispatch_presence p CROSS JOIN gate');
          }
          return original(sql, params);
        }) as typeof manager.query;
        const locked = await manager.getRepository(TripRequest).findOneOrFail({
          where: { id: second.id }, lock: { mode: 'pessimistic_write' },
        });
        await service['allocateNext'](manager, locked);
      });
      // Observe the actual blocked query rather than relying on a sleep's timing.
      const limit = Date.now() + 5000;
      let blocked = false;
      while (!blocked && Date.now() < limit) {
        const rows = await source.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=782341 AND NOT granted");
        blocked = rows.length > 0;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      const locked = await runner.manager.getRepository(TripRequest).findOneOrFail({
        where: { id: first.id }, lock: { mode: 'pessimistic_write' },
      });
      await service['allocateNext'](runner.manager, locked);
      await runner.commitTransaction();
      await competing;
      expect(candidateReads).toBe(1);
      expect(new Set((await offers(first.id)).map(o => o.driverId))).toEqual(new Set([closest.user.id, successor.user.id]));
      expect(await offers(second.id)).toHaveLength(0);
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await competing?.catch(() => undefined);
      await runner.release();
    }
  }, 15000);

  it('selects a previously muted driver for scheduled and immediate requests without waiting 24 hours', async () => {
    const d = await driver();
    await service.registerNotifications(d.user.id, 2);
    await source.query(`INSERT INTO nearby_driver_ring_state ("driverId", "missedCount", "mutedUntil")
      VALUES ($1,4,now() + interval '24 hours')`, [d.user.id]);
    const scheduled = await request(false), immediate = await request();
    await service.notifyScheduledRequest(scheduled.id); await service.tick();
    expect(await offers(immediate.id)).toHaveLength(1);
    expect(await source.query(`SELECT id FROM notifications WHERE "userId" = $1 AND data ->> 'type' = 'trip_request_nearby'`, [d.user.id])).toHaveLength(1);
  });

  it('hides old driver order alerts from a passenger inbox and unread counts while retaining own updates', async () => {
    const owner = await passenger();
    const repository = source.getRepository(Notification);
    for (const type of ['trip_request', 'new_trip_request', 'driver_dispatch_offer', 'trip_request_nearby', 'trip_request_accepted', 'trip_request_reopened']) {
      await repository.save({ userId: owner.id, fcmToken: 'synthetic-token', title: 'Test', body: 'Test', data: { type }, isActive: true, isRead: false });
    }
    const inbox = new NotificationService(new ConfigService(), repository, source.getRepository(User), source.getRepository(TripRequest));
    const result = await inbox.findAllByUser(owner.id, { limit: 1 });
    expect(result.notifications).toHaveLength(1); expect(result.total).toBe(2); expect(result.unreadCount).toBe(2);
    const all = await inbox.findAllByUser(owner.id);
    expect(all.notifications.map(n => n.data?.type).sort()).toEqual(['trip_request_accepted', 'trip_request_reopened']);
    await source.getRepository(User).update(owner.id, { role: UserRole.DRIVER, status: UserStatus.ACTIVE });
    expect((await inbox.findAllByUser(owner.id)).total).toBe(6);
    await source.getRepository(User).update(owner.id, { status: UserStatus.SUSPENDED });
    expect((await inbox.findAllByUser(owner.id)).total).toBe(2);
  });

  it('alerts legacy and current compatible drivers for tomorrow without assigning or blocking them', async () => {
    await driver(15.31, VehicleType.MOTORCYCLE_TWO_WHEELS, 2);
    await driver(15.311, VehicleType.CAR, 1);
    const legacy = await driver(15.312); // Receives an ordinary push, not exclusion.
    const near = await driver(15.313), far = await driver(15.32);
    await service.registerNotifications(near.user.id, 2); await service.registerNotifications(far.user.id, 2);
    const r = await request(false, 2);
    await source.getRepository(TripRequest).update(r.id, {
      departureDateMin: new Date(Date.now() + 86_400_000), departureDateMax: new Date(Date.now() + 90_000_000),
    });
    await Promise.all([service.notifyScheduledRequest(r.id), service.notifyScheduledRequest(r.id)]);
    const rows = await source.query('SELECT * FROM notifications WHERE "eventKey" LIKE $1', [`nearby-scheduled-request:${r.id}:%`]);
    expect(rows).toHaveLength(3); expect(rows.map(row => row.userId).sort()).toEqual([legacy.user.id, near.user.id, far.user.id].sort());
    expect(rows[0].data).toMatchObject({ type: 'trip_request_nearby', ringAlert: 'nearby-request-v1' });
    expect(await offers(r.id)).toHaveLength(0);
    expect(await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).toMatchObject({ status: 'pending', selectedDriverId: null });
    expect((await service.status(near.user.id)).available).toBe(true);
  });

  it('does not ring an explicitly disabled or out-of-radius position for a scheduled request', async () => {
    const stale = await driver(15.31), distant = await driver(16.3);
    await service.registerNotifications(stale.user.id, 2); await service.registerNotifications(distant.user.id, 2);
    await service.setPresence(stale.user.id, { available: false });
    const r = await request(false); await service.notifyScheduledRequest(r.id);
    expect(await source.query('SELECT id FROM notifications WHERE "eventKey" LIKE $1', [`nearby-scheduled-request:${r.id}:%`])).toHaveLength(0);
  });

  it('migrates and rolls back the urgent index without altering notification rows', async () => {
    const migration = new IndexNearbyRequestAlerts1780000066000();
    const runner = source.createQueryRunner();
    try {
      await runner.startTransaction(); await migration.up(runner); await runner.commitTransaction();
      const [index] = await source.query("SELECT indexdef FROM pg_indexes WHERE indexname = 'IDX_notifications_urgent_outbox_v2'");
      expect(index.indexdef).toContain('trip_request_nearby');
      await runner.startTransaction(); await migration.down(runner); await runner.commitTransaction();
      expect(await source.query("SELECT 1 FROM pg_indexes WHERE indexname = 'IDX_notifications_urgent_outbox'")).toHaveLength(1);
      await runner.startTransaction(); await migration.up(runner); await runner.commitTransaction();
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); }
  });

  const editor = () => {
    const edits = new TripRequestsService(source.getRepository(TripRequest), source.getRepository(DriverOffer),
      source.getRepository(User), source.getRepository(Vehicle), {} as never, {} as never, {} as never,
      {} as never, {} as never, nonPremiumSubscriptions() as never, {} as never, {} as never);
    jest.spyOn(edits, 'findOne').mockImplementation(async id => source.getRepository(TripRequest).findOneByOrFail({ id }) as never);
    jest.spyOn(edits as any, 'notifyPassengerAboutDriverOffer').mockResolvedValue(undefined);
    jest.spyOn(edits as any, 'sanitizeDriverOffer').mockImplementation(async offer => offer);
    return edits;
  };

  const browsing = () => {
    const edits = editor(); (edits.findOne as jest.Mock).mockRestore();
    jest.spyOn(edits as any, 'sanitizeTripRequest').mockImplementation(async value => value);
    return edits;
  };

  driverChoiceRecommendationTests(() => ({ source, driver, passenger, editor }));

  homeDiscoveryPostgresTests(() => ({ source, driver, request, browsing }));
  counterOfferPostgresTests(() => ({ source, driver, request, editor }));

  it('guest ride keeps the payer, restricts the contact to the assigned driver and ignores organizer GPS', async () => {
    const owner = await passenger(), chosen = await driver(), edits = editor();
    (edits.findOne as jest.Mock).mockRestore();
    (edits as any).driverDispatch = service;
    const guestPassenger = { name: 'Invité Test', phone: '081 000 0000', consent: true as const };
    await expect(edits.create(owner.id, { guestPassenger } as any)).rejects.toMatchObject({ status: 503 });
    (edits as any).guestConfig = { get: (name: string) => name === 'GUEST_RIDES_ENABLED' ? 'true' : undefined };
    const created = await edits.create(owner.id, { targetDriverId: chosen.user.id, immediateDispatch: true,
      departureLocation: 'Départ test', arrivalLocation: 'Arrivée test', departureCoordinates: [15.31, -4.3],
      arrivalCoordinates: [15.32, -4.3], departureDateMin: new Date(Date.now() + 60_000).toISOString(),
      departureDateMax: new Date(Date.now() + 600_000).toISOString(), vehicleType: VehicleType.CAR,
        arrivalReference: '  ',
        guestPassenger,
        maxPricePerSeat: 2500,
      });
      expect(
        await source
          .getRepository(TripRequest)
          .findOneByOrFail({ id: created.id }),
      ).toMatchObject({
        departureReference: null,
        arrivalReference: null,
      });
    const contact = { name: guestPassenger.name, phone: '+243810000000' };
    expect(created.guestPassenger).toEqual(contact);
    expect(created.passenger.id).toBe(owner.id);
    expect(created.isGuestRide).toBe(true);
    expect((await source.getRepository(TripRequest).findOneByOrFail({ id: created.id })).guestPassenger).toBeUndefined();
    await waitForDispatchCycles();
    const before = await edits.findOne(created.id, chosen.user.id);
    expect(before.isGuestRide).toBe(true);
    expect(JSON.stringify(before)).not.toContain(contact.phone);
    expect(JSON.stringify(before)).not.toContain(contact.name);
    const [invitation] = await offers(created.id);
    await service.respond(chosen.user.id, invitation.id, 'accept');
    expect((await edits.findOne(created.id, chosen.user.id)).guestPassenger).toEqual(contact);
    const trip = await source.getRepository(Trip).save({ driverId: chosen.user.id, vehicleId: chosen.vehicle.id,
      tripRequestId: created.id, status: TripStatus.PENDING, departureDate: new Date(Date.now() + 60000),
      departureLocation: 'Départ', arrivalLocation: 'Arrivée', totalSeats: 3, availableSeats: 1, pricePerSeat: 2500 });
    await source.getRepository(TripRequest).update(created.id, { tripId: trip.id });
    const repo = source.getRepository(Booking);
    const booking = await repo.save({ passengerId: owner.id, tripId: trip.id, numberOfSeats: 1, isGuestRide: true, status: BookingStatus.ACCEPTED });
    const other = await repo.save({ passengerId: (await passenger()).id, tripId: trip.id, numberOfSeats: 1, status: BookingStatus.ACCEPTED });
    const response = new BookingResponseInterceptor(repo);
    const [pickup] = await source.query(PICKUP_SUMMARY_SQL, [created.id, chosen.user.id]);
    expect(pickup).toMatchObject({ passengerName: 'Passager invité', passengerPositionAt: null });
    const page = await response.present([booking, other], chosen.user.id) as any[];
    expect(page[0].guestPassenger).toEqual(contact);
    expect(page[1].guestPassenger).toBeUndefined();
    expect((await edits.findOne(created.id, chosen.user.id)).guestPassenger).toEqual(contact);
    expect(await readPassengerTrackingBooking(repo, booking.id, owner.id)).toBeNull();
    expect(await readPassengerTrackingBooking(repo, other.id, other.passengerId)).toBeTruthy();
    await repo.update(booking.id, { droppedOff: true });
    expect((await response.present(booking, chosen.user.id) as any).guestPassenger).toBeUndefined();
    expect((await edits.findOne(created.id, chosen.user.id)).guestPassenger).toBeUndefined();
  }, 20000);

  it('guest ride on a published trip keeps contacts scoped through acceptance, pickup and dropoff', async () => {
    const owner = await passenger(), chosen = await driver(), otherOwner = await passenger();
    const trip = await source.getRepository(Trip).save({ driverId: chosen.user.id, vehicleId: chosen.vehicle.id,
      status: TripStatus.PENDING, departureDate: new Date(Date.now() + 60000),
      departureLocation: 'Départ', arrivalLocation: 'Arrivée', totalSeats: 3, availableSeats: 2, pricePerSeat: 2500 });
    const repo = source.getRepository(Booking);
    const personal = await repo.save({ passengerId: otherOwner.id, tripId: trip.id, numberOfSeats: 1, status: BookingStatus.ACCEPTED });
    await source.transaction(async manager => {
      const migration = new GuestBookings1780000176000();
      await migration.down(manager.queryRunner!);
      await migration.up(manager.queryRunner!);
      expect((await manager.findOneByOrFail(Booking, { id: personal.id })).isGuestRide).toBe(false);
    });
    const guest = { name: 'Test Invité', phone: '+243810000000' };
    const booking = await repo.save({ passengerId: owner.id, tripId: trip.id, numberOfSeats: 1, status: BookingStatus.PENDING,
      isGuestRide: true, guestPassenger: guestRecord({ ...guest, consent: true }) });
    expect((await repo.findOneByOrFail({ id: booking.id })).guestPassenger).toBeUndefined();
    const response = new BookingResponseInterceptor(repo);
    const present = (id: string) => response.present(booking, id) as Promise<any>;
    expect((await present(owner.id)).guestPassenger).toEqual(guest);
    expect(await present(chosen.user.id)).toMatchObject({ isGuestRide: true });
    expect((await present(chosen.user.id)).guestPassenger).toBeUndefined();
    await expect(present(otherOwner.id)).rejects.toThrow();
    await repo.update(booking.id, { status: BookingStatus.ACCEPTED });
    const page = await response.present([booking, personal], chosen.user.id) as any[];
    expect(page[0].guestPassenger).toEqual(guest);
    expect(page[1].guestPassenger).toBeUndefined();
    expect(await readPassengerTrackingBooking(repo, booking.id, owner.id)).toBeNull();
    expect(await readPassengerTrackingBooking(repo, personal.id, otherOwner.id)).toBeTruthy();
    await source.getRepository(Trip).update(trip.id, { status: TripStatus.ACTIVE,
      currentLocation: { type: 'Point', coordinates: [15.31, -4.3] }, lastLocationUpdateAt: new Date() });
    await repo.update(booking.id, { pickedUp: true });
    const live = await response.present({ ...booking, trip }, owner.id) as any;
    expect(live.trip.currentLocation.coordinates).toEqual([15.31, -4.3]);
    await repo.update(booking.id, { droppedOff: true });
    expect((await present(chosen.user.id)).guestPassenger).toBeUndefined();
    expect((await response.present({ ...booking, trip }, owner.id) as any).trip.currentLocation).toBeNull();
  }, 20000);

  it('guest ride migration preserves existing requests and can be replayed', async () => {
    const r = await request(false), migration = new GuestTripRequests1780000175000();
    await source.transaction(async manager => {
      const runner = manager.queryRunner!;
      await migration.down(runner);
      await migration.up(runner);
      await migration.up(runner);
      expect((await manager.findOneByOrFail(TripRequest, { id: r.id })).isGuestRide).toBe(false);
    });
  });

  it('guest ride rejects incomplete contact, absent consent, recovery and KYC-only rides', () => {
    const guest = { name: 'Jean Test', phone: '+243810000000', consent: true as const };
    expect(guestRecord(undefined)).toBeNull();
    expect(() => guestRecord({ ...guest, name: '   ' })).toThrow();
    expect(() => guestRecord({ ...guest, phone: '123' })).toThrow();
    expect(() => guestRecord({ ...guest, consent: false as never })).toThrow();
    expect(() => guestRecord(guest, randomUUID())).toThrow();
    expect(() => assertGuestIdentity({ isGuestRide: true }, true)).toThrow();
    expect(() => assertGuestIdentity({ isGuestRide: false }, true)).not.toThrow();
  });

  it('previews only the viewing driver’s schedule on detail and rechecks it after rescheduling or cancellation', async () => {
    const d = await driver(), other = await driver(), r = await request(false), reads = browsing();
    const trip = await source.getRepository(Trip).save({
      driverId: d.user.id, vehicleId: d.vehicle.id, status: TripStatus.PENDING,
      departureDate: r.departureDateMin, departureLocation: 'Départ prévu', arrivalLocation: 'Arrivée prévue',
      totalSeats: 4, availableSeats: 4, pricePerSeat: 1000,
    });
    const controller = new TripRequestsController(reads);
    const detail = (viewer: string) => controller.findOne(r.id, { user: { userId: viewer } });
    expect((await detail(d.user.id)).driverScheduleConflict).toEqual({
      kind: 'trip', id: trip.id, driverId: d.user.id, departure: trip.departureLocation,
      arrival: trip.arrivalLocation, departureDate: trip.departureDate.toISOString(), status: 'upcoming',
    });
    expect((await detail(r.passengerId)).driverScheduleConflict).toBeUndefined();
    expect((await detail(other.user.id)).driverScheduleConflict).toBeUndefined();
    expect((await reads.findOne(r.id, d.user.id)).driverScheduleConflict).toBeUndefined();
    await source.getRepository(Trip).update(trip.id, { departureDate: new Date(Date.now() + 86400000) });
    expect((await detail(d.user.id)).driverScheduleConflict).toBeUndefined();
    await source.getRepository(Trip).update(trip.id, { departureDate: r.departureDateMin });
    expect((await detail(d.user.id)).driverScheduleConflict?.id).toBe(trip.id);
    await source.getRepository(Trip).update(trip.id, { status: TripStatus.CANCELLED });
    expect((await detail(d.user.id)).driverScheduleConflict).toBeUndefined();
    expect(await source.getRepository(TripRequest).findOneByOrFail({ id: r.id }))
      .toMatchObject({ status: TripRequestStatus.PENDING, selectedDriverId: null });
  });

  it('hides Kinshasa requests from Kisangani across legacy lists, pages, detail, contact and direct acceptance', async () => {
    const d = await driver(), r = await request(false), edits = browsing();
    await source.getRepository(TripRequest).update(r.id, { createdAt: new Date('2026-01-01T00:00:00Z') });
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(25.2,0.52),4326)::geography WHERE "driverId" = $1`, [d.user.id]);
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    expect(await edits.findRequestPage(d.user.id, false, {})).toMatchObject({ data: [], total: 0 });
    await expect(edits.findOne(r.id, d.user.id)).rejects.toMatchObject({ status: 404 });
    await expect(edits.getPassengerContact(r.id, d.user.id)).rejects.toMatchObject({ status: 404 });
    await expect(edits.acceptTripRequest(d.user.id, r.id, {})).rejects.toMatchObject({ status: 404 });
    expect(await edits.findOne(r.id, r.passengerId)).toMatchObject({ id: r.id });
    expect((await edits.findRequestPage(r.passengerId, true, {})).data).toHaveLength(1);
    // Moving after acceptance must not hide an existing assignment or its history.
    await source.getRepository(TripRequest).update(r.id, { status: TripRequestStatus.DRIVER_SELECTED, selectedDriverId: d.user.id, selectedAt: new Date() });
    expect(await edits.findOne(r.id, d.user.id)).toMatchObject({ id: r.id });
  });

  it('enforces the 5 km boundary with durable old positions and fails closed without a usable position', async () => {
    const d = await driver(), r = await request(false), edits = browsing();
    await source.getRepository(TripRequest).update(r.id, { createdAt: new Date('2026-01-01T00:00:00Z') });
    for (const [distance, count] of [[4999, 1], [5001, 0]]) {
      await source.query(`UPDATE driver_dispatch_presence SET position = ST_Project(
        ST_SetSRID(ST_MakePoint(15.31,-4.3),4326)::geography, $2::double precision, 0::double precision),
        "updatedAt" = now() - interval '30 days', "expiresAt" = now() - interval '29 days' WHERE "driverId" = $1`, [d.user.id, distance]);
      expect(await edits.findAll(d.user.id)).toHaveLength(count);
      const page = await edits.findRequestPage(d.user.id, false, {});
      expect(page.data).toHaveLength(count); expect(page.total).toBe(count);
    }
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(15.31,-4.3),4326)::geography,
      "discoveryEnabled" = false WHERE "driverId" = $1`, [d.user.id]);
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    await source.query('DELETE FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    await expect(assertRequestDriverProximity(source.manager, r.id, d.user.id)).rejects.toMatchObject({ status: 404 });
  });

  it('uses the newest known location rather than allowing an older nearby location to bypass the radius', async () => {
    const d = await driver(), r = await request(false), edits = browsing();
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '1 hour' WHERE "driverId" = $1`, [d.user.id]);
    const trip = await source.getRepository(Trip).save({ driverId: d.user.id, vehicleId: d.vehicle.id, status: TripStatus.ACTIVE,
      departureLocation: 'Test', arrivalLocation: 'Test', departureDate: new Date(), availableSeats: 2, totalSeats: 4, pricePerSeat: 1000,
      currentLocation: { type: 'Point', coordinates: [25.2, 0.52] }, lastLocationUpdateAt: new Date() });
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    await source.getRepository(Trip).update(trip.id, { currentLocation: r.departurePoint });
    expect(await edits.findAll(d.user.id)).toHaveLength(1);
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() + interval '1 second',
      position = ST_SetSRID(ST_MakePoint(25.2,0.52),4326)::geography WHERE "driverId" = $1`, [d.user.id]);
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    expect(await sequentialCandidates(source.manager, r)).toHaveLength(0);
  });

  it('ranks recently located drivers before a closer 47-hour-old position, without excluding it', async () => {
    const nearOld = await driver(15.3101), middle = await driver(15.315), far = await driver(15.33), r = await request();
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '47 hours',
      "expiresAt" = now() - interval '2 days', "discoveryEnabled" = true WHERE "driverId" = $1`, [nearOld.user.id]);
    expect((await sequentialCandidates(source.manager, r)).map(c => c.driverId))
      .toEqual([middle.user.id, far.user.id, nearOld.user.id]);
    // A fresh fix restores plain distance ordering immediately.
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() WHERE "driverId" = $1`, [nearOld.user.id]);
    expect((await sequentialCandidates(source.manager, r)).map(c => c.driverId))
      .toEqual([nearOld.user.id, middle.user.id, far.user.id]);
  });

  it('rechecks queued candidates and pending push delivery when the driver leaves the pickup radius', async () => {
    const d = await driver(), r = await request();
    expect((await sequentialCandidates(source.manager, r)).map(c => c.driverId)).toEqual([d.user.id]);
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(25.2,0.52),4326)::geography WHERE "driverId" = $1`, [d.user.id]);
    await source.transaction(async manager => {
      expect(await lockNextQueuedCandidate(manager, r, [d.user.id])).toEqual({ driverId: d.user.id, candidate: null });
    });
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(15.31,-4.3),4326)::geography WHERE "driverId" = $1`, [d.user.id]);
    await service.tick(); const [offer] = await offers(r.id);
    const notification = await source.getRepository(Notification).findOneByOrFail({ eventKey: `dispatch-offer:${offer.id}` });
    const delivery = new NotificationService(new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }),
      source.getRepository(Notification), source.getRepository(User), source.getRepository(TripRequest));
    expect(await delivery['isCriticalNotificationStillDeliverable'](notification)).toBe(true);
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(25.2,0.52),4326)::geography WHERE "driverId" = $1`, [d.user.id]);
    expect(await delivery['isCriticalNotificationStillDeliverable'](notification)).toBe(false);
    expect((await service.status(d.user.id)).pendingOfferId).toBeNull();
    await expect(service.getOffer(d.user.id, offer.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.respond(d.user.id, offer.id, 'accept')).rejects.toMatchObject({ status: 404 });
    expect((await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).selectedDriverId).toBeNull();
  });

  it('does not broadcast legacy request notifications nationwide', async () => {
    const near = await driver(), far = await driver(25.2), r = await request(false), edits = editor();
    const sendToMultiple = jest.fn().mockResolvedValue(undefined);
    (edits as any).notificationService = { sendToMultiple };
    await edits['notifyDriversAboutTripRequest'](r);
    expect(sendToMultiple).toHaveBeenCalledTimes(1);
    expect(sendToMultiple.mock.calls[0][4]).toEqual([near.user.id]);
    expect(sendToMultiple.mock.calls[0][0]).not.toContain(far.user.fcmToken);
  });


  it('request map shows only live positions without exposing account identifiers', async () => {
    const first = await driver(15.311), second = await driver(15.3115), far = await driver(15.8), stale = await driver(15.32);
    const r = await request(false);
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '11 minutes' WHERE "driverId" = $1`, [stale.user.id]);
    const map = await requestSearchMap(source.manager, r.passengerId, r.id);
    expect(map.total).toBe(2); expect(map.groups).toHaveLength(1);
    expect(map.groups[0]).toEqual({ id: '-4.3:15.31', latitude: -4.3, longitude: 15.31, count: 2 });
    expect(map.vehicles.map(v => v.longitude)).toEqual([15.31, 15.31]);
    expect(new Set(map.vehicles.map(v => v.id)).size).toBe(2);
    expect(map.vehicles.every(v => v.latitude === -4.3 && v.vehicleType === 'car')).toBe(true);
    expect(map.vehicles.every(v => Date.now() - Date.parse(v.positionUpdatedAt) < 60_000)).toBe(true);
    expect(JSON.stringify(map)).not.toContain(first.vehicle.id);
    expect(JSON.stringify(map)).not.toContain(first.user.id);
    expect(JSON.stringify(map)).not.toContain(second.user.id);
    await expect(requestSearchMap(source.manager, far.user.id, r.id)).rejects.toThrow('Commande introuvable');
    await declineRequestForDriver(source.manager, first.user.id, r.id);
    expect((await requestSearchMap(source.manager, r.passengerId, r.id)).total).toBe(1);
    await source.getRepository(TripRequest).update(r.id, { status: TripRequestStatus.CANCELLED });
    expect(await requestSearchMap(source.manager, r.passengerId, r.id)).toMatchObject({ searching: false, total: 0, groups: [], vehicles: [] });
  });

  it('online activation requires a fresh fix, moves the same vehicle, and going offline withdraws a ringing invitation', async () => {
    const d = await driver();
    const id = d.user.id;
    const r = await request(true);
    const map = () => requestSearchMap(source.manager, r.passengerId, r.id);
    const fix = (longitude: number, age = 0) => ({ longitude, latitude: -4.3, accuracy: 10,
      recordedAt: new Date(Date.now() - age).toISOString() });
    await service.setPresence(id, { available: false });
    expect(await service.status(id)).toMatchObject({ driverOnline: false, available: false });
    await expect(service.recordPosition(id, fix(15.31, 30000), true)).rejects.toThrow();
    await expect(service.recordPosition(id, { ...fix(15.31), accuracy: 150 }, true)).rejects.toThrow();
    expect((await map()).total).toBe(0);
    expect(await service.recordPosition(id, fix(15.311), true)).toMatchObject({ driverOnline: true });
    const first = (await map()).vehicles[0];
    await expect(service.recordPosition(id, fix(15.312, 31000), false, true)).rejects.toThrow();
    await service.recordPosition(id, fix(15.312), false, true);
    expect((await map()).vehicles).toMatchObject([{ id: first.id, longitude: 15.31 }]);
    await service.tick();
    expect(await offers(r.id)).toMatchObject([{ status: 'pending' }]);
    await service.setPresence(id, { available: false });
    expect(await offers(r.id)).toMatchObject([{ status: 'cancelled' }]);
    expect(await service.recordPosition(id, fix(15.313))).toMatchObject({ driverOnline: false, pendingOfferId: null });
    expect((await map()).total).toBe(0);
    const [row] = await source.query('SELECT ST_X(position::geometry) AS longitude FROM driver_dispatch_presence WHERE "driverId"=$1', [id]);
    expect(row.longitude).toBe(15.312);
    await source.query('DELETE FROM driver_dispatch_presence WHERE "driverId"=$1', [id]);
    expect(await service.recordPosition(id, fix(15.314), false, true)).toMatchObject({ driverOnline: false });
    expect((await map()).total).toBe(0);
  });

  it('request map preserves targeted audiences and never counts the passenger-driver as a nearby driver', async () => {
    const chosen = await driver(15.311), other = await driver(15.32), r = await request(false);
    await source.getRepository(TripRequest).update(r.id, { targetDriverId: chosen.user.id });
    expect((await requestSearchMap(source.manager, r.passengerId, r.id)).total).toBe(1);
    await source.getRepository(TripRequest).update(r.id, { targetDriverId: null, passengerId: chosen.user.id });
    const map = await requestSearchMap(source.manager, chosen.user.id, r.id);
    expect(map.total).toBe(1); expect(map.vehicles[0].longitude).toBe(15.32);
    await service.setPresence(other.user.id, { available: false });
    expect((await requestSearchMap(source.manager, chosen.user.id, r.id)).total).toBe(0);
  });

  it('request map keeps the ringing driver visible for this request but not another request', async () => {
    await driver();
    const r = await request(true);
    await service.tick();
    expect(await offers(r.id)).toHaveLength(1);
    expect((await requestSearchMap(source.manager, r.passengerId, r.id)).total).toBe(1);
    const another = await request(false);
    expect((await requestSearchMap(source.manager, another.passengerId, another.id)).total).toBe(0);
  });


  it('target choice searches only nearby drivers, including name/ID searches, without exposing private contact/location data', async () => {
    const near = await driver(), far = await driver(15.8), owner = await passenger();
    await source.getRepository(User).update(far.user.id, { firstName: 'Known', lastName: 'Driver' });
    const query = { latitude: -4.3, longitude: 15.31, vehicleType: VehicleType.CAR, seats: 1 };
    const nearby = await findDriverChoices(source.manager, owner.id, query);
    expect(nearby.map(d => d.id)).toEqual([near.user.id]);
    expect(Object.keys(nearby[0]).sort()).toEqual(['distanceKm', 'hasTransportedPassenger', 'id', 'name', 'sectorTripCount', 'vehicle', 'vehicleType']);
    expect(nearby[0].vehicleType).toBe(VehicleType.CAR);
    expect(await findDriverChoices(source.manager, owner.id, { ...query, search: 'Known' })).toEqual([]);
    expect(await findDriverChoices(source.manager, owner.id, { ...query, search: far.user.id })).toEqual([]);
    expect(await findDriverChoices(source.manager, near.user.id, query)).toEqual([]);
    expect(await findDriverChoices(source.manager, owner.id, { ...query, search: "%' OR 1=1--" })).toEqual([]);
    await expect(validateTargetDriver(source.manager, owner.id, far.user.id, query)).rejects.toThrow();
    await expect(validateTargetDriver(source.manager, owner.id, near.user.id, query)).resolves.toBeUndefined();
    await expect(validateTargetDriver(source.manager, near.user.id, near.user.id, query)).rejects.toThrow();
    await expect(validateTargetDriver(source.manager, owner.id, randomUUID(), query)).rejects.toThrow();
    await expect(validateTargetDriver(source.manager, owner.id, near.user.id, { ...query, seats: 5 })).rejects.toThrow();
  });

  it.each([true, false])('targets only the chosen driver within 5 km (immediate=%s)', async immediate => {
    const chosen = await driver(15.8), other = await driver(), r = await request(immediate);
    await source.getRepository(TripRequest).update(r.id, { targetDriverId: chosen.user.id });
    if (immediate) await service.tick(); else await service.notifyScheduledRequest(r.id);
    expect(await offers(r.id)).toHaveLength(0);
    expect(await source.query(`SELECT id FROM notifications WHERE data ->> 'tripRequestId' = $1`, [r.id])).toHaveLength(0);
    expect(await sequentialCandidates(source.manager, { ...r, targetDriverId: chosen.user.id })).toHaveLength(0);
    await source.query(`UPDATE driver_dispatch_presence SET position = ST_SetSRID(ST_MakePoint(15.311,-4.3),4326)::geography WHERE "driverId" = $1`, [chosen.user.id]);
    if (immediate) {
      await service.tick();
      expect((await offers(r.id)).map(o => o.driverId)).toEqual([chosen.user.id]);
    } else await service.notifyScheduledRequest(r.id);
    const notices = await source.query(`SELECT "userId" FROM notifications WHERE data ->> 'tripRequestId' = $1`, [r.id]);
    expect(notices.map(n => n.userId)).toEqual([chosen.user.id]);
    const fake = { id: randomUUID(), userId: other.user.id, data: { type: 'trip_request_nearby', tripRequestId: r.id } };
    expect(await prepareNearbyRequestRinging(source.manager, fake as any)).toBe(false);
  });

  it('keeps a targeted order private across reads, direct acceptance, offers and refusal', async () => {
    const chosen = await driver(), other = await driver(15.32), r = await request(false), edits = editor();
    await source.getRepository(TripRequest).update(r.id, { targetDriverId: chosen.user.id });
    await source.query(`UPDATE trip_requests SET "createdAt" = '2026-01-01 00:00:00' WHERE id = $1`, [r.id]);
    (edits.findOne as jest.Mock).mockRestore();
    jest.spyOn(edits as any, 'sanitizeTripRequest').mockImplementation(async value => value);
    expect(await edits.findOne(r.id, chosen.user.id)).toMatchObject({ targetDriverId: chosen.user.id });
    await expect(edits.findOne(r.id, other.user.id)).rejects.toMatchObject({ status: 404 });
    expect(await edits.findAll(other.user.id)).toHaveLength(0);
    expect(await edits.findRequestPage(other.user.id, false, {})).toMatchObject({ data: [], total: 0 });
    expect((await edits.findRequestPage(chosen.user.id, false, {})).data).toHaveLength(1);
    await expect(edits.acceptTripRequest(other.user.id, r.id, { vehicleId: other.vehicle.id } as any)).rejects.toMatchObject({ status: 404 });
    await expect(edits.createDriverOffer(other.user.id, r.id, { vehicleId: other.vehicle.id } as any)).rejects.toMatchObject({ status: 404 });
    await expect(declineRequestForDriver(source.manager, other.user.id, r.id)).rejects.toMatchObject({ status: 404 });
    const shared = new SharedTripOffersService(source, {} as any);
    await expect(shared.context(other.user.id, r.id)).rejects.toMatchObject({ status: 404 });
  });

  it('hides even an expired invitation after a subsequent explicit request refusal', async () => {
    const d = await driver(), r = await request(), reads = browsing();
    await service.tick();
    const [offer] = await offers(r.id);
    await source.query(`UPDATE trip_request_dispatch_offers SET status='expired',
      "expiresAt"=now() - interval '1 second' WHERE id=$1`, [offer.id]);
    // The end of the ring alone does not constitute a refusal.
    await expect(service.getOffer(d.user.id, offer.id)).resolves.toMatchObject({ actionable: false });
    await expect(reads.findOne(r.id, d.user.id)).resolves.toMatchObject({ id: r.id });
    await service.declineNearbyRequest(d.user.id, r.id);
    await expect(reads.findOne(r.id, d.user.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.getOffer(d.user.id, offer.id)).rejects.toMatchObject({ status: 404 });
    await expect(reads.findOne(r.id, r.passengerId)).resolves.toMatchObject({ id: r.id });
  });

  it('never broadcasts a targeted refusal until its owner explicitly broadens the request', async () => {
    const chosen = await driver(), other = await driver(15.32), r = await request(), edits = editor();
    (edits as any).driverDispatch = service;
    await source.getRepository(TripRequest).update(r.id, { targetDriverId: chosen.user.id });
    await service.tick();
    const [offer] = await offers(r.id);
    await service.respond(chosen.user.id, offer.id, 'decline');
    await expect(service.getOffer(chosen.user.id, offer.id)).rejects.toMatchObject({ status: 404 });
    await expect(browsing().findOne(r.id, chosen.user.id)).rejects.toMatchObject({ status: 404 });
    await service.tick();
    expect((await offers(r.id)).map(o => o.driverId)).toEqual([chosen.user.id]);
    await expect(edits.openToNearbyDrivers(other.user.id, r.id)).rejects.toMatchObject({ status: 404 });
    const opened = await edits.openToNearbyDrivers(r.passengerId, r.id);
    expect(opened.targetDriverId).toBeNull();
    await waitForDispatchCycles(); await service.tick();
    expect((await offers(r.id)).filter(o => o.status === 'pending').map(o => o.driverId)).toEqual([other.user.id]);
    await edits.openToNearbyDrivers(r.passengerId, r.id); await waitForDispatchCycles();
    expect((await offers(r.id)).filter(o => o.driverId === other.user.id)).toHaveLength(1);
    await source.getRepository(TripRequest).update(r.id, { status: TripRequestStatus.DRIVER_SELECTED, selectedDriverId: other.user.id });
    await expect(edits.openToNearbyDrivers(r.passengerId, r.id)).rejects.toMatchObject({ status: 409 });
  });

  it('creates a targeted request through the service and preserves its invitation when broadening', async () => {
    const chosen = await driver(), other = await driver(15.32), owner = await passenger(), edits = editor();
    (edits as any).driverDispatch = service;
    const created = await edits.create(owner.id, { targetDriverId: chosen.user.id, immediateDispatch: true,
      departureLocation: 'Départ test', arrivalLocation: 'Arrivée test', departureCoordinates: [15.31, -4.3],
      arrivalCoordinates: [15.32, -4.3], departureDateMin: new Date(Date.now() + 60_000).toISOString(),
      departureDateMax: new Date(Date.now() + 600_000).toISOString(), vehicleType: VehicleType.CAR, maxPricePerSeat: 2500 });
    expect(created.targetDriverId).toBe(chosen.user.id); await waitForDispatchCycles();
    const [invitation] = await offers(created.id); expect(invitation.driverId).toBe(chosen.user.id);
    await edits.openToNearbyDrivers(owner.id, created.id); await waitForDispatchCycles(); await service.tick();
    expect((await offers(created.id)).filter(o => o.status === 'pending').map(o => o.driverId)).toEqual([chosen.user.id]);
    await service.respond(chosen.user.id, invitation.id, 'accept');
    const saved = await source.getRepository(TripRequest).findOneByOrFail({ id: created.id });
    expect(saved.selectedDriverId).toBe(chosen.user.id);
    expect((await offers(created.id)).find(o => o.driverId === other.user.id)).toBeUndefined();
  });

  it('target audience migration refuses a rollback that would expose private requests', async () => {
    const chosen = await driver(), r = await request(false), runner = source.createQueryRunner();
    const migration = new TargetTripRequestDriver1780000096000();
    try {
      await source.getRepository(TripRequest).update(r.id, { targetDriverId: chosen.user.id });
      await expect(migration.down(runner)).rejects.toThrow('audience restriction');
      await source.getRepository(TripRequest).update(r.id, { targetDriverId: null });
      await migration.down(runner); await migration.up(runner);
      expect((await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).targetDriverId).toBeNull();
    } finally { await runner.release(); }
  });

  it('keeps a refused scheduled request out of lists, pagination and subsequent invitations for that driver only', async () => {
    const d = await driver(), other = await driver(15.32), r = await request(false);
    // Stable historical timestamp: this test isolates refusal from local Windows/PG timezone defaults.
    await source.query(`UPDATE trip_requests SET "createdAt" = '2026-01-01 00:00:00' WHERE id = $1`, [r.id]);
    const edits = editor();
    jest.spyOn(edits as any, 'sanitizeTripRequest').mockImplementation(async value => value);
    await declineRequestForDriver(source.manager, d.user.id, r.id);
    expect(await edits.findAll(d.user.id)).toHaveLength(0);
    expect(await edits.findAll(other.user.id)).toHaveLength(1);
    expect(await edits.findRequestPage(d.user.id, false, {})).toMatchObject({ data: [], total: 0 });
    expect((await edits.findRequestPage(other.user.id, false, {})).data).toHaveLength(1);
    expect((await edits.findRequestPage(r.passengerId, true, {})).data).toHaveLength(1);
    await service.notifyScheduledRequest(r.id);
    const notices = await source.query(`SELECT "userId" FROM notifications WHERE data ->> 'tripRequestId' = $1`, [r.id]);
    expect(notices.map(n => n.userId)).toEqual([other.user.id]);
  });

  it('publishes a terminal hint after a classical offer acceptance using a partial TypeORM update', async () => {
    const d = await driver(), r = await request(false), edits = editor();
    const offer = await edits.createDriverOffer(d.user.id, r.id, { vehicleId: d.vehicle.id,
      proposedDepartureDate: new Date(Date.now() + 60000).toISOString(), pricePerSeat: 2500, availableSeats: 1 });
    const publish = jest.fn(), changes = new RideAlertChanges(source, { publish } as any);
    try {
      await edits.acceptDriverOffer(r.passengerId, r.id, { offerId: offer.id });
      const acceptance = await source.query(`SELECT * FROM notifications WHERE "eventKey"=$1`, [`offer-accepted:${offer.id}`]);
      expect(acceptance).toHaveLength(1);
      expect(acceptance[0]).toMatchObject({ userId: d.user.id, fcmToken: '', status: 'pending', data: {
        type: 'offer_accepted', driverId: d.user.id, passengerId: r.passengerId, tripRequestId: r.id, offerId: offer.id,
      } });
      await expect(edits.acceptDriverOffer(r.passengerId, r.id, { offerId: offer.id })).rejects.toThrow();
      expect(await source.query(`SELECT id FROM notifications WHERE "eventKey"=$1`, [`offer-accepted:${offer.id}`])).toHaveLength(1);
      for (let attempt = 0; attempt < 100 && publish.mock.calls.length < 2; attempt++)
        await new Promise(resolve => setTimeout(resolve, 20));
      expect(publish).toHaveBeenCalledWith(d.user.id, { kind: 'changed', requestId: r.id, terminal: true });
      expect(publish).toHaveBeenCalledWith(r.passengerId, { kind: 'changed', requestId: r.id, terminal: true });
    } finally { changes.onModuleDestroy(); }
  });

  it('expires concurrent requests with one durable outbox event and no HTTP inside the transaction', async () => {
    const r = await request(false);
    await source.getRepository(TripRequest).update(r.id, { departureDateMax: new Date(Date.now() - 4 * 3600_000) });
    await Promise.all([editor().markExpiredTripRequests(), editor().markExpiredTripRequests()]);
    expect((await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).status).toBe('expired');
    const events = await source.query(`SELECT * FROM notifications WHERE data ->> 'tripRequestId' = $1`, [r.id]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: 'pending', data: { type: 'trip_request_expired' } });
  });

  it.each(['expiration', 'overdue'])('rolls back %s state when the outbox cannot be persisted', async kind => {
    const r = await request(false), d = await driver();
    const overdue = kind === 'overdue';
    await source.getRepository(TripRequest).update(r.id, {
      departureDateMax: new Date(Date.now() - (overdue ? 5 * 60_000 : 4 * 3600_000)),
      status: overdue ? TripRequestStatus.DRIVER_SELECTED : TripRequestStatus.PENDING,
      selectedDriverId: overdue ? d.user.id : null,
    });
    await source.query(`ALTER TABLE notifications ADD CONSTRAINT audit_fail_outbox CHECK (false) NOT VALID`);
    const run = () => overdue ? editor().notifyPassengersAboutOverdueDriverPickup() : editor().markExpiredTripRequests();
    try {
      await expect(run()).rejects.toThrow();
      const current = await source.getRepository(TripRequest).findOneByOrFail({ id: r.id });
      expect(current.status).toBe(overdue ? 'driver_selected' : 'pending');
      expect(current.driverPickupOverdueNotifiedAt).toBeNull();
      expect(await source.getRepository(Notification).count()).toBe(0);
    } finally { await source.query('ALTER TABLE notifications DROP CONSTRAINT audit_fail_outbox'); }
    await run(); await run();
    expect(await source.getRepository(Notification).count()).toBe(1);
  });

  it('bounds each expiration tick to 100 requests and processes the remainder on the next tick', async () => {
    const base = await request(false), repository = source.getRepository(TripRequest);
    await repository.save(Array.from({ length: 100 }, () => repository.create({ ...base, id: randomUUID() })));
    await repository.update({ passengerId: base.passengerId }, { departureDateMax: new Date(Date.now() - 4 * 3600_000) });
    await editor().markExpiredTripRequests();
    expect(await repository.countBy({ status: TripRequestStatus.EXPIRED })).toBe(100);
    expect(await source.getRepository(Notification).count()).toBe(100);
    await editor().markExpiredTripRequests();
    expect(await repository.countBy({ status: TripRequestStatus.EXPIRED })).toBe(101);
  });

  it('does not let unaccepted requests in their third hour starve accepted requests past two hours', async () => {
    const base = await request(false), repository = source.getRepository(TripRequest);
    await repository.save(Array.from({ length: 100 }, () => repository.create({ ...base, id: randomUUID() })));
    await repository.update({ passengerId: base.passengerId }, { departureDateMax: new Date(Date.now() - 150 * 60_000) });
    const accepted = await request(false), d = await driver();
    await repository.update(accepted.id, { status: TripRequestStatus.DRIVER_SELECTED, selectedDriverId: d.user.id,
      departureDateMax: new Date(Date.now() - 135 * 60_000) });
    await editor().markExpiredTripRequests();
    expect(await repository.countBy({ status: TripRequestStatus.EXPIRED })).toBe(1);
    expect((await repository.findOneByOrFail({ id: accepted.id })).status).toBe('expired');
    expect(await repository.countBy({ status: TripRequestStatus.PENDING })).toBe(101);
  });

  it('editing cancels an old dispatch invitation atomically, and stale acceptance is refused', async () => {
    const d = await driver(); const r = await request(); await service.tick();
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    await editor().update(r.passengerId, r.id, { description: 'Entrée côté rue' });
    expect((await offers(r.id))[0].status).toBe('cancelled');
    await expect(service.respond(d.user.id, offer.id, 'accept')).rejects.toThrow();
    expect((await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).selectedDriverId).toBeNull();
  });

  it('background dispatch checks do not invalidate an open edit form', async () => {
    await driver(); const r = await request();
    await service.tick(); await service.tick();
    const current = await source.getRepository(TripRequest).findOneByOrFail({ id: r.id });
    expect(current.updatedAt.getTime()).toBe(r.updatedAt.getTime());
    await expect(editor().update(r.passengerId, r.id, { expectedUpdatedAt: r.updatedAt.toISOString(), description: 'Repère ajouté' })).resolves.toMatchObject({ description: 'Repère ajouté' });
  });

  it('one of a concurrent edit and dispatch acceptance wins; the loser cannot change the assignment', async () => {
    const d = await driver(); const r = await request(); await service.tick(); const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    const result = await Promise.allSettled([
      editor().update(r.passengerId, r.id, { description: 'Nouvelles conditions' }),
      service.respond(d.user.id, offer.id, 'accept'),
    ]);
    expect(result.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const final = await source.getRepository(TripRequest).findOneByOrFail({ id: r.id });
    if (result[0].status === 'fulfilled') {
      expect(final.description).toBe('Nouvelles conditions');
      expect(final.selectedDriverId).toBeNull();
    } else {
      expect(final.status).toBe('driver_selected');
      expect(final.description).not.toBe('Nouvelles conditions');
    }
  });

  it('editing a classical request retires persisted offers; those old terms cannot be accepted', async () => {
    const d = await driver(); const r = await request(false); const edits = editor();
    const offer = await edits.createDriverOffer(d.user.id, r.id, { vehicleId: d.vehicle.id,
      proposedDepartureDate: new Date(Date.now() + 60000).toISOString(), pricePerSeat: 2500, availableSeats: 1 });
    await edits.update(r.passengerId, r.id, { description: 'Nouveau point de rencontre' });
    expect((await source.getRepository(DriverOffer).findOneByOrFail({ id: offer.id })).status).toBe('rejected');
    await expect(edits.acceptDriverOffer(r.passengerId, r.id, { offerId: offer.id })).rejects.toThrow('disponible');
    const replacement = await edits.createDriverOffer(d.user.id, r.id, { vehicleId: d.vehicle.id,
      proposedDepartureDate: new Date(Date.now() + 60000).toISOString(), pricePerSeat: 2500, availableSeats: 1 });
    await expect(edits.acceptDriverOffer(r.passengerId, r.id, { offerId: replacement.id })).resolves.toMatchObject({ status: 'driver_selected', selectedDriverId: d.user.id });
    expect((await source.getRepository(DriverOffer).findOneByOrFail({ id: offer.id })).status).toBe('rejected');
  });

  it('stores received/displayed once, rejects a different account, and rolls back the additive receipt migration', async () => {
    const runner = source.createQueryRunner(), migration = new RideNotificationReceipts1780000093000();
    await runner.connect();
    try {
      await migration.up(runner);
      await new RideDeliveryRecovery1780000094000().up(runner);
      await runner.query(`ALTER TABLE ride_notification_receipts ADD COLUMN "audioEvents" jsonb NOT NULL DEFAULT '{}'::jsonb`);
      const d = await driver(), r = await request(); await service['allocate'](r.id);
      const n = await source.getRepository(Notification).findOneByOrFail({ userId: d.user.id });
      expect(await recordRideNotificationReceipt(source.manager, randomUUID(), n.id, 'displayed')).toEqual({ received: false });
      await recordRideNotificationReceipt(source.manager, d.user.id, n.id);
      const [first] = await source.query('SELECT * FROM ride_notification_receipts');
      expect(first.displayedAt).toBeNull();
      await recordRideNotificationReceipt(source.manager, d.user.id, n.id, 'displayed');
      await recordRideNotificationReceipt(source.manager, d.user.id, n.id, 'displayed');
      const rows = await source.query('SELECT * FROM ride_notification_receipts');
      expect(rows).toHaveLength(1); expect(rows[0].receivedAt).toEqual(first.receivedAt);
      expect(rows[0].displayedAt).toBeInstanceOf(Date);
    } finally { await new RideDeliveryRecovery1780000094000().down(runner); await migration.down(runner); await runner.release(); }
  });

  it('retries an unacknowledged v6 delivery once across replicas, preserves deadlines, and skips displayed/iOS', async () => {
    const runner=source.createQueryRunner(), receiptMigration=new RideNotificationReceipts1780000093000(), recovery=new RideDeliveryRecovery1780000094000();
    await receiptMigration.up(runner); await recovery.up(runner);
    await runner.query(`ALTER TABLE ride_notification_receipts ADD COLUMN "audioEvents" jsonb NOT NULL DEFAULT '{}'::jsonb`);
    try {
      const d=await driver(), r=await request(); await service['allocate'](r.id);
      const n=await source.getRepository(Notification).findOneByOrFail({userId:d.user.id});
      await source.query(`UPDATE notifications SET status='sent', data=data || '{"nativeDeliveryVersion":6}'::jsonb,
        "updatedAt"=now()-interval '13 seconds' WHERE id=$1`,[n.id]);
      const results=await Promise.all([recoverUnacknowledgedRides(source.manager),recoverUnacknowledgedRides(source.manager)]);
      expect(results.reduce((a,b)=>a+b,0)).toBe(1);
      expect((await source.getRepository(Notification).findOneByOrFail({id:n.id})).data!.expiresAt).toBe(n.data!.expiresAt);
      await source.query(`UPDATE notifications SET status='sent', "updatedAt"=now()-interval '13 seconds' WHERE id=$1`,[n.id]);
      expect(await recoverUnacknowledgedRides(source.manager)).toBe(0);
      await source.query('DELETE FROM ride_notification_retries');
      const observedAt=new Date(Date.now()-1000).toISOString();
      await recordRideNotificationReceipt(source.manager,d.user.id,n.id,'displayed',{source:'native', observedAt});
      expect(await recoverUnacknowledgedRides(source.manager)).toBe(0);
      const [receipt]=await source.query('SELECT * FROM ride_notification_receipts');
      expect(receipt.clientObservedAt.toISOString()).toBe(observedAt); expect(receipt.source).toBe('native');
      await source.query('DELETE FROM ride_notification_receipts');
      await source.query(`UPDATE notifications SET data=data || '{"nativeDeliveryVersion":5}'::jsonb WHERE id=$1`,[n.id]);
      expect(await recoverUnacknowledgedRides(source.manager)).toBe(0);
    } finally {await recovery.down(runner);await receiptMigration.down(runner);await runner.release();}
  });

  it('local E2E: nearby allocation -> HTTP push -> native card (optional emulator) -> HTTP receipt -> decline/accept', async () => {
    const runner=source.createQueryRunner(), receiptMigration=new RideNotificationReceipts1780000093000(), recovery=new RideDeliveryRecovery1780000094000();
    await receiptMigration.up(runner); await recovery.up(runner);
    await runner.query(`ALTER TABLE ride_notification_receipts ADD COLUMN "audioEvents" jsonb NOT NULL DEFAULT '{}'::jsonb`);
    const wire: any[]=[]; const realFetch=global.fetch;
    const provider=createHttpServer(async(req,res)=>{
      let body='';for await(const part of req) body+=part; wire.push(JSON.parse(body).message);
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({name:'local/fcm-message'}));
    });
    await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
    const providerUrl=`http://127.0.0.1:${(provider.address() as any).port}`;
    const transport=jest.spyOn(global,'fetch').mockImplementation((url,options)=>{
      if(!String(url).startsWith('https://fcm.googleapis.com/v1/projects/local-test/')) throw new Error('External network forbidden');
      return realFetch(providerUrl,options);
    });
    let app:any;
    try {
      const d1=await driver(), d2=await driver(15.315); await driver(16.3);
      await service.registerNotifications(d1.user.id,6); await service.registerNotifications(d2.user.id,6);
      const r=await request(); await service['allocate'](r.id);
      const delivery=new NotificationService(new ConfigService({DRIVER_DISPATCH_ENABLED:'true'}),source.getRepository(Notification),source.getRepository(User),source.getRepository(TripRequest));
      delivery['firebaseApp']={options:{projectId:'local-test',credential:{getAccessToken:async()=>({access_token:'local-test-only',expires_in:3600})}}} as any;
      await delivery.dispatchUrgentNotifications();
      expect(wire).toHaveLength(2); expect(wire.map(x=>x.data.driverId).sort()).toEqual([d1.user.id,d2.user.id].sort());
      expect(wire.every(x=>x.data.nativeAlert==='driver-v6' && x.android.priority==='HIGH')).toBe(true);
      const builder=Test.createTestingModule({controllers:[DriverDispatchController],providers:[{provide:DriverDispatchService,useValue:service}]});
      // Authentication fixture only; production business authorization/DTO/controller/service remain real.
      const module=await builder.overrideGuard(JwtAuthGuard).useValue({canActivate:(context:any)=>{
        const req=context.switchToHttp().getRequest();const id=req.headers['x-local-driver'];
        if(![d1.user.id,d2.user.id].includes(id)) return false;req.user={userId:id};return true;
      }}).compile();
      app=module.createNestApplication();app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));await app.init();
      for(const d of [d1,d2]) {
        const payload=wire.find(x=>x.data.driverId===d.user.id).data;
        let observedAt=new Date().toISOString();
        if(process.env.RIDE_AUDIT_ADB) {
          const adb=process.env.RIDE_AUDIT_ADB, serial=process.env.RIDE_AUDIT_SERIAL ?? 'emulator-5554';
          if(!/^emulator-\d+$/.test(serial)) throw new Error('Only a local emulator is allowed');
          const invoke=(args:string[])=>execFileSync(adb,['-s',serial,...args],{encoding:'utf8',windowsHide:true,timeout:15000});
          invoke(['shell','am','broadcast','-n','com.zwanga.audit/.AuditReceiver','--es','operation','native-payload','--es','payload',Buffer.from(JSON.stringify(payload)).toString('base64')]);
          let receipt:any;const until=Date.now()+10000;
          while(Date.now()<until) {
            try{receipt=JSON.parse(invoke(['shell','run-as','com.zwanga.audit','cat','files/ride-audit-result.json']));if(receipt.notificationId===payload.notificationId)break;}catch{}
            await new Promise(done=>setTimeout(done,250));
          }
          expect(receipt).toMatchObject({notificationId:payload.notificationId,completed:true,count:1,actions:2,restorable:true,receipt:{displayed:true}});
          observedAt=new Date(receipt.receipt.displayedAt).toISOString();
        }
        await supertest(app.getHttpServer()).post(`/driver-dispatch/notifications/${payload.notificationId}/received`).set('x-local-driver',d.user.id)
          .send({stage:'displayed',source:process.env.RIDE_AUDIT_ADB?'native':'javascript',observedAt}).expect(201,{received:true});
        const foreign=d===d1?d2:d1;
        await supertest(app.getHttpServer()).post(`/driver-dispatch/notifications/${payload.notificationId}/received`).set('x-local-driver',foreign.user.id).send({stage:'displayed'}).expect(201,{received:false});
        await supertest(app.getHttpServer()).put(`/driver-dispatch/offers/${payload.offerId}/respond`).set('x-local-driver',d.user.id)
          .send({decision:d===d1?'decline':'accept'}).expect(200);
      }
      const completed=await source.getRepository(TripRequest).findOneByOrFail({id:r.id});
      expect(completed.selectedDriverId).toBe(d2.user.id); expect(completed.status).toBe(TripRequestStatus.DRIVER_SELECTED);
      expect(completed.tripId).toBeNull(); // The trip is created when the selected driver starts it.
      expect(await source.query('SELECT * FROM ride_notification_receipts')).toHaveLength(2);
    } finally {
      transport.mockRestore();if(app)await app.close();provider.closeAllConnections();await new Promise<void>(done=>provider.close(()=>done()));
      await recovery.down(runner);await receiptMigration.down(runner);await runner.release();
    }
  },120000);

  it('recovers a crashed push claim in 20 seconds and fences the obsolete worker', async () => {
    const d = await driver(), r = await request(); await service['allocate'](r.id);
    const repository = source.getRepository(Notification);
    const n = await repository.findOneByOrFail({ userId: d.user.id });
    const originalExpiry = n.data!.expiresAt;
    await source.query(`UPDATE notifications SET status = 'pending', "errorMessage" = 'TRANSACTIONAL_PUSH_CLAIMED:old',
      "updatedAt" = clock_timestamp() - interval '21 seconds' WHERE id = $1`, [n.id]);
    ownPushClaim(n, 'TRANSACTIONAL_PUSH_CLAIMED:old');
    const delivery = new NotificationService(new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }),
      repository, source.getRepository(User), source.getRepository(TripRequest));
    const send = jest.spyOn(delivery as any, 'deliverSavedNotification').mockImplementation(async (claimed: Notification) => {
      expect(await renewPushClaim(repository, n)).toBe(false);
      n.status = NotificationStatus.SENT;
      expect(await saveNotificationResult(repository, n)).toBe(false);
      expect(claimed.data!.expiresAt).toBe(originalExpiry);
      claimed.status = NotificationStatus.SENT; claimed.errorMessage = null;
      return saveNotificationResult(repository, claimed);
    });
    await delivery.dispatchUrgentNotifications();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await repository.findOneByOrFail({ id: n.id })).status).toBe('sent');
    send.mockRestore();
  });

  it.each([
    ['driver_dispatch_offer', 35, 41], ['trip_request_nearby', 35, 41], ['new_booking', 55, 61],
  ])('recovers realtime %s within its own window, not another notification type window', async (type, within, expired) => {
    const d = await driver(), r = await request(); await service['allocate'](r.id);
    const n = await source.getRepository(Notification).findOneByOrFail({ userId: d.user.id });
    await source.query(`UPDATE notifications SET data=jsonb_set(data,'{type}',to_jsonb($2::text)),
      "createdAt" = now() - $3 * interval '1 second' WHERE id = $1`, [n.id, type, within]);
    expect(await claimRideRealtimeNotifications(source.manager)).toContain(n.id);
    await source.query('DELETE FROM ride_realtime_deliveries');
    await source.query(`UPDATE notifications SET "createdAt" = now() - $2 * interval '1 second' WHERE id = $1`, [n.id, expired]);
    expect(await claimRideRealtimeNotifications(source.manager)).not.toContain(n.id);
  });

  it.each([
    ['driver_dispatch_offer', 35, 41], ['trip_request_nearby', 35, 41], ['new_booking', 43, 46],
  ])('ACK recovery preserves the separate request/booking windows for %s', async (type, within, expired) => {
    const runner = source.createQueryRunner(), receipt = new RideNotificationReceipts1780000093000(), recovery = new RideDeliveryRecovery1780000094000();
    await receipt.up(runner); await recovery.up(runner);
    try {
      const d = await driver(), r = await request(); await service['allocate'](r.id);
      const n = await source.getRepository(Notification).findOneByOrFail({ userId: d.user.id });
      await source.query(`UPDATE notifications SET status='sent',
        data=jsonb_set(data,'{type}',to_jsonb($2::text)) || '{"nativeDeliveryVersion":6}'::jsonb,
        "createdAt"=now()-$3*interval '1 second',"updatedAt"=now()-interval '13 seconds' WHERE id=$1`, [n.id, type, within]);
      expect(await recoverUnacknowledgedRides(source.manager)).toBe(1);
      await source.query('DELETE FROM ride_notification_retries');
      await source.query(`UPDATE notifications SET status='sent',"updatedAt"=now()-interval '13 seconds',
        "createdAt"=now()-$2*interval '1 second' WHERE id=$1`, [n.id, expired]);
      expect(await recoverUnacknowledgedRides(source.manager)).toBe(0);
    } finally { await recovery.down(runner); await receipt.down(runner); await runner.release(); }
  });

  it('broadcasts to nearby drivers, deduplicates ticks and cancels siblings after the first acceptance', async () => {
    const near = await driver(), next = await driver(15.315), far = await driver(15.32);
    await driver(16.3); // Outside 5 km.
    const r = await request();
    await service.tick(); await service.tick();
    const invitations = await offers(r.id);
    expect(new Set(invitations.map(o => o.driverId))).toEqual(new Set([near.user.id, next.user.id, far.user.id]));
    expect(invitations.every(o => o.status === 'pending')).toBe(true);
    await service.respond(near.user.id, invitations.find(o => o.driverId === near.user.id).id, 'decline');
    await service.respond(far.user.id, invitations.find(o => o.driverId === far.user.id).id, 'accept');
    await service.tick();
    const current = await offers(r.id);
    expect(current.filter(o => o.status === 'accepted')).toHaveLength(1);
    expect(current.filter(o => o.status === 'pending')).toHaveLength(0);
    expect((await source.getRepository(TripRequest).findOneByOrFail({ id: r.id })).selectedDriverId).toBe(far.user.id);
    expect(await source.query(`SELECT id FROM notifications WHERE data ->> 'type' = 'driver_dispatch_offer'
      AND data ->> 'tripRequestId' = $1`, [r.id])).toHaveLength(3);
  });
  it('continues a bounded broadcast on subsequent ticks while previous offers are pending', async () => {
    for (let i = 0; i < 51; i++) await driver();
    const r = await request(); await service['allocate'](r.id);
    expect(await offers(r.id)).toHaveLength(50);
    await service['allocate'](r.id);
    expect(await offers(r.id)).toHaveLength(51);
    await service['allocate'](r.id);
    expect(await offers(r.id)).toHaveLength(51);
  });
  it('commits the successor and its push before responding even when the global cron is busy', async () => {
    const d = await driver(), next = await driver(15.32), r = await request();
    await service['allocate'](r.id);
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    service['ticking'] = true;
    try {
      await expect(service.respond(d.user.id, offer.id, 'decline')).resolves.toMatchObject({ status: 'declined' });
      const pending = (await offers(r.id)).find(o => o.status === 'pending');
      expect(pending.driverId).toBe(next.user.id);
      expect(await source.getRepository(Notification).countBy({ eventKey: `dispatch-offer:${pending.id}` })).toBe(1);
      expect(notifications.dispatchUrgentNotifications).toHaveBeenCalledTimes(1);
      expect(dispatchCycles).not.toHaveBeenCalled();
    } finally { service['ticking'] = false; }
  });

  it('deduplicates concurrent refusals and cron allocation without skipping the next driver', async () => {
    const d = await driver(), next = await driver(15.32), r = await request();
    await driver(15.33);
    await service['allocate'](r.id);
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    await Promise.all([service.respond(d.user.id, offer.id, 'decline'),
      service.respond(d.user.id, offer.id, 'decline'), service['allocate'](r.id)]);
    await service.respond(d.user.id, offer.id, 'decline');
    const current = await offers(r.id);
    expect(current).toHaveLength(3);
    expect(current.filter(o => o.status === 'pending')).toHaveLength(2);
    expect(current.some(o => o.status === 'pending' && o.driverId === next.user.id)).toBe(true);
    expect(await source.query(`SELECT id FROM notifications WHERE data ->> 'type' = 'driver_dispatch_offer'
      AND data ->> 'tripRequestId' = $1`, [r.id])).toHaveLength(3);
  });

  it('keeps an exhausted request open without re-inviting refusals and can find a newly available driver', async () => {
    const d = await driver(), r = await request();
    await service['allocate'](r.id);
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    await service.respond(d.user.id, offer.id, 'decline');
    await service.tick(); await service.tick();
    expect((await offers(r.id)).map(o => o.status)).toEqual(['declined']);
    const next = await driver(15.32);
    await service.tick();
    expect((await offers(r.id)).find(o => o.status === 'pending').driverId).toBe(next.user.id);
  });

  it.each(['cancelled', 'expired', 'assigned'])('does not advance a request that is %s', async state => {
    const d = await driver(), next = await driver(15.32), r = await request();
    await service['allocate'](r.id);
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    await source.getRepository(TripRequest).update(r.id, state === 'expired'
      ? { departureDateMax: new Date(Date.now() - 1) }
      : state === 'assigned' ? { selectedDriverId: next.user.id }
        : { status: TripRequestStatus.CANCELLED });
    await expect(service.respond(d.user.id, offer.id, 'decline')).rejects.toThrow();
    await service['allocate'](r.id);
    expect(await offers(r.id)).toHaveLength(2);
  });
  it('a recent position automatically makes a v2 driver eligible, without availability or vehicle setup', async () => {
    const d = await driver();
    await source.query('DELETE FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    await service.registerNotifications(d.user.id, 2);
    const state = await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31,
      accuracy: 20, recordedAt: new Date().toISOString() });
    expect(state).toMatchObject({ available: true, automatic: true, positionFreshSeconds: 300 });
    const r = await request();
    await service.tick();
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    expect(offer.driverId).toBe(d.user.id);
    await expect(service.respond(d.user.id, offer.id, 'accept')).resolves.toMatchObject({ status: 'accepted' });
  });
  it('selects another compatible owned vehicle automatically and preserves it on the next GPS update', async () => {
    const d = await driver(15.31, VehicleType.MOTORCYCLE_TWO_WHEELS, 2);
    const car = await source.getRepository(Vehicle).save({ ownerId: d.user.id, brand: 'Test', model: 'Test',
      color: 'Test', licensePlate: randomUUID(), type: VehicleType.CAR });
    const r = await request(); await service.tick();
    const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    expect(offer.vehicleId).toBe(car.id);
    const state = await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20, recordedAt: new Date().toISOString() });
      expect(state.presence?.vehicleId).toBe(car.id);
    await expect(service.respond(d.user.id, offer.id, 'accept')).resolves.toMatchObject({ status: 'accepted' });
  });
  it.each([true, false])('alerts with a 47-hour-old position despite its expired legacy lease (immediate=%s)', async immediate => {
    const d = await driver();
    await source.query('DELETE FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    const recordedAt = new Date(Date.now() - 47 * 3_600_000).toISOString();
    const state = await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20, recordedAt });
    expect(state).toMatchObject({ available: true, locationPolicy: 'last_known', positionExpires: false });
    const r = await request(immediate);
    if (immediate) {
      await service['allocate'](r.id);
      const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
      expect(offer.driverId).toBe(d.user.id);
      await expect(service.respond(d.user.id, offer.id, 'accept')).resolves.toMatchObject({ status: 'accepted' });
      expect((await service.status(d.user.id)).available).toBe(false); // Busy, not expired GPS.
    } else {
      await expect(service.notifyScheduledRequest(r.id)).resolves.toBe(true);
      const rows = await source.query('SELECT "userId" FROM notifications WHERE data ->> \'tripRequestId\' = $1', [r.id]);
      expect(rows.map(row => row.userId)).toEqual([d.user.id]);
    }
  });

  it('does not replace a newer known position with a delayed older sample', async () => {
    const d = await driver();
    await source.query('DELETE FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    const latest = new Date(Date.now() - 86_400_000).toISOString();
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20, recordedAt: latest });
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 16.3, accuracy: 20,
      recordedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() });
    const [row] = await source.query('SELECT ST_X(position::geometry) AS longitude, "updatedAt" FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    expect(row.longitude).toBe(15.31);
    expect(row.updatedAt.toISOString()).toBe(latest);
  });

  it('preserves an explicit opt-out across GPS updates and late legacy heartbeats', async () => {
    const d = await driver();
      const { leaseId } = d;
    await service.setPresence(d.user.id, { available: false });
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20, recordedAt: new Date().toISOString() });
    await service.setPresence(d.user.id, { available: true, leaseId, vehicleId: d.vehicle.id, seats: 4, latitude: -4.3, longitude: 15.31 });
    expect((await service.status(d.user.id)).available).toBe(false);
    const r = await request(); await service['allocate'](r.id);
    expect(await offers(r.id)).toHaveLength(0);
    await service.setPresence(d.user.id, { available: true, vehicleId: d.vehicle.id, seats: 4, latitude: -4.3, longitude: 15.31 });
    expect((await service.status(d.user.id)).available).toBe(true);
  });

  it('preserves legacy expired rows until a subsequent GPS update, without a blanket reactivation', async () => {
    const d = await driver();
    await source.query(`UPDATE driver_dispatch_presence SET "discoveryEnabled" = NULL,
      "updatedAt" = now() - interval '8 days', "expiresAt" = now() - interval '7 days' WHERE "driverId" = $1`, [d.user.id]);
    expect((await service.status(d.user.id)).available).toBe(false);
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20,
      recordedAt: new Date(Date.now() - 86_400_000).toISOString() });
    expect((await service.status(d.user.id)).available).toBe(true);
  });

  it('keeps locations but does not invite a driver while already assigned to a request', async () => {
    const d = await driver(), assigned = await request();
    await source.query(`UPDATE trip_requests SET status = 'driver_selected', "selectedDriverId" = $2 WHERE id = $1`, [assigned.id, d.user.id]);
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.312, accuracy: 20, recordedAt: new Date().toISOString() });
    const [row] = await source.query('SELECT ST_X(position::geometry) AS longitude FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
    expect(row.longitude).toBe(15.312);
    const next = await request(); await service['allocate'](next.id);
    expect(await offers(next.id)).toHaveLength(0);
  });

  it('applies and rolls back the additive location migration without changing stored positions', async () => {
    const d = await driver(), migration = new RetainDriverLastLocation1780000076000();
    const runner = source.createQueryRunner();
    try {
      await migration.down(runner);
      const [before] = await source.query('SELECT "updatedAt", ST_AsText(position) AS point FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
      await migration.up(runner);
      const [after] = await source.query('SELECT "updatedAt", ST_AsText(position) AS point, "discoveryEnabled" FROM driver_dispatch_presence WHERE "driverId" = $1', [d.user.id]);
      expect(after).toEqual({ ...before, discoveryEnabled: null });
    } finally { await runner.release(); }
  });
  it('does not dispatch scheduled requests, stale positions or incompatible vehicles', async () => {
    await driver(15.31, VehicleType.MOTORCYCLE_TWO_WHEELS, 2);
    const car = await driver();
    await service.setPresence(car.user.id, { available: false });
    const scheduled = await request(false); const immediate = await request();
    await service.tick();
    expect(await offers(scheduled.id)).toHaveLength(0); expect(await offers(immediate.id)).toHaveLength(0);
  });
  it('accepts once under simultaneous retries and protects ownership and processed offers', async () => {
    const d = await driver(); const r = await request(); await service.tick(); const offer = (await offers(r.id)).find(o => o.driverId === d.user.id);
    await expect(service.respond(randomUUID(), offer.id, 'accept')).rejects.toThrow('introuvable');
    const results = await Promise.all([service.respond(d.user.id, offer.id, 'accept'), service.respond(d.user.id, offer.id, 'accept')]);
    expect(results.map(v => v.status)).toEqual(['accepted', 'accepted']);
    expect((await source.query('SELECT * FROM driver_offers WHERE "tripRequestId" = $1', [r.id]))).toHaveLength(1);
    expect((await source.query('SELECT * FROM notifications WHERE "eventKey" = $1', [`dispatch-accepted:${offer.id}`]))).toHaveLength(1);
    await expect(service.respond(d.user.id, offer.id, 'decline')).rejects.toThrow('traitée');
    expect((await service.status(d.user.id)).available).toBe(false);
  });
  it('publishes cancellation hints to the passenger and invited driver only after commit', async () => {
    const d = await driver(); const r = await request(); await service.tick();
    const publish = jest.fn();
    const changes = new RideAlertChanges(source, { publish } as any);
    try {
      await source.transaction(async manager => {
        const request = await manager.getRepository(TripRequest).findOneByOrFail({ id: r.id });
        request.status = TripRequestStatus.CANCELLED;
        await manager.getRepository(TripRequest).save(request);
        expect(publish).not.toHaveBeenCalled();
      });
      for (let attempt = 0; attempt < 100 && publish.mock.calls.length < 2; attempt++)
        await new Promise(resolve => setTimeout(resolve, 20));
      expect(new Set(publish.mock.calls.map(call => call[0]))).toEqual(new Set([d.user.id, r.passengerId]));
      expect(publish.mock.calls.every(call => call[1].terminal === true && call[1].requestId === r.id)).toBe(true);
    } finally { changes.onModuleDestroy(); }
  });
  it('a timeout advances to the next driver and a delayed push cannot resurrect the old invitation', async () => {
    const near = await driver(); const far = await driver(15.32); const r = await request();
    await service.tick(); const first = (await offers(r.id)).find(o => o.driverId === near.user.id);
    await source.query('UPDATE trip_request_dispatch_offers SET "expiresAt" = now() - interval \'1 second\' WHERE id = $1', [first.id]);
    await expect(service.respond(near.user.id, first.id, 'accept')).rejects.toThrow('expiré');
    await service.tick();
    expect((await offers(r.id)).find(o => o.driverId === far.user.id).status).toBe('pending');
    expect((await offers(r.id)).find(o => o.driverId === near.user.id).status).toBe('expired');
    const oldPush = await source.getRepository(Notification).findOneByOrFail({ eventKey: `dispatch-offer:${first.id}` });
    oldPush.data!.expiresAt = new Date(Date.now() - 1000).toISOString();
    expect((await offers(r.id)).filter(o => o.status === 'pending').map(o => o.driverId)).toEqual([far.user.id]);
    const delivery = new NotificationService(new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }),
      source.getRepository(Notification), source.getRepository(User), source.getRepository(TripRequest));
    expect(await delivery['isCriticalNotificationStillDeliverable'](oldPush)).toBe(false);
  });
  it('a late heartbeat cannot reactivate a driver who went offline', async () => {
      const d = await driver();
      const { leaseId } = d;
    await service.setPresence(d.user.id, { available: false });
    await service.setPresence(d.user.id, { available: true, vehicleId: d.vehicle.id, seats: 4, latitude: -4.3, longitude: 15.31, leaseId });
    expect((await service.status(d.user.id)).available).toBe(false);
  });

  it('does not allocate a second invitation for one request even across concurrent workers', async () => {
    const a = await driver(), r = await request(), b = await driver(15.32);
    await Promise.all([service['allocate'](r.id), service['allocate'](r.id)]);
    await service['allocate'](r.id);
    expect(new Set((await offers(r.id)).map(o => o.driverId))).toEqual(new Set([a.user.id, b.user.id]));
  });

  it('does not reserve the same driver for two simultaneous requests', async () => {
    await driver(); await driver(15.32);
    const a = await request(), b = await request();
    await Promise.all([service['allocate'](a.id), service['allocate'](b.id)]);
    await service['allocate'](a.id); await service['allocate'](b.id);
    const first = await offers(a.id), second = await offers(b.id);
    expect(first.length + second.length).toBe(2);
    expect(new Set([...first, ...second].map(o => o.driverId)).size).toBe(2);
  });

  const legacyBroadcast = async (requestId: string, d: Awaited<ReturnType<typeof driver>>) => {
    await source.query(`INSERT INTO trip_request_dispatch_offers (id,"requestId","driverId","vehicleId",seats,"expiresAt")
      VALUES ($1,$2,$3,$4,4,now() + interval '30 seconds') ON CONFLICT DO NOTHING`, [randomUUID(), requestId, d.user.id, d.vehicle.id]);
  };

  it('only one driver wins concurrent acceptance of invitations left by the old broadcast version', async () => {
    const a = await driver(), b = await driver(15.32), r = await request();
    await service['allocate'](r.id);
    await legacyBroadcast(r.id, b);
    const invitations = await offers(r.id);
    expect(invitations).toHaveLength(2);
    const results = await Promise.allSettled(invitations.map(o => service.respond(o.driverId, o.id, 'accept')));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const current = await offers(r.id);
    expect(current.filter(o => o.status === 'accepted')).toHaveLength(1);
    expect(current.filter(o => o.status === 'cancelled')).toHaveLength(1);
    const selected = await source.getRepository(TripRequest).findOneByOrFail({ id: r.id });
    expect([a.user.id, b.user.id]).toContain(selected.selectedDriverId);
    expect(await source.getRepository(DriverOffer).countBy({ tripRequestId: r.id })).toBe(1);
  });

  it('keeps one winner across three independent pools and an idempotent winner retry', async () => {
    const drivers = await Promise.all([driver(), driver(15.311), driver(15.312), driver(15.313)]);
    const r = await request(); await service['allocate'](r.id);
    for (const d of drivers) await legacyBroadcast(r.id, d);
    const invitations = await offers(r.id); expect(invitations).toHaveLength(4);
    const replicas = [new DataSource({ ...source.options, synchronize: false }), new DataSource({ ...source.options, synchronize: false })];
    try {
      for (const replica of replicas) await replica.initialize();
      const services = [service, ...replicas.map(db => new DriverDispatchService(db,
        new ConfigService({ DRIVER_DISPATCH_ENABLED: 'true' }), notifications as never))];
      const results = await Promise.allSettled(invitations.map((o, i) => services[i % 3].respond(o.driverId, o.id, 'accept')));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      for (const result of results) if (result.status === 'rejected') expect(result.reason.getStatus()).toBe(409);
      const winner = (await offers(r.id)).find(o => o.status === 'accepted');
      await expect(services[2].respond(winner.driverId, winner.id, 'accept')).resolves.toMatchObject({ status: 'accepted' });
      expect(await source.getRepository(DriverOffer).countBy({ tripRequestId: r.id })).toBe(1);
    } finally { for (const replica of replicas) if (replica.isInitialized) await replica.destroy(); }
  });

  it.each(['cancelled', 'expired'])('rechecks %s state after waiting in response admission', async reason => {
    const d = await driver(), r = await request(); await service['allocate'](r.id);
    const [offer] = await offers(r.id), budget = dispatchResponseAdmission(source);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const holders = Array.from({ length: budget.capacity }, () => budget.run(() => held));
    const response = service.respond(d.user.id, offer.id, 'accept').catch(error => error);
    try {
      expect(budget.snapshot().waiting).toBe(1);
      if (reason === 'cancelled') await source.query("UPDATE trip_requests SET status='cancelled' WHERE id=$1", [r.id]);
      else await source.query(`UPDATE trip_request_dispatch_offers SET "expiresAt"=now()-interval '1 second' WHERE id=$1`, [offer.id]);
    } finally { release(); await Promise.all(holders); }
    expect((await response).getStatus()).toBe(409);
    expect(await source.getRepository(DriverOffer).countBy({ tripRequestId: r.id })).toBe(0);
  });

  it('keeps all other broadcast invitations pending after individual refusals', async () => {
    const a = await driver(), b = await driver(15.32), c = await driver(15.33), r = await request();
    await service['allocate'](r.id); await legacyBroadcast(r.id, b);
    const first = (await offers(r.id)).find(o => o.driverId === a.user.id);
    await service.respond(a.user.id, first.id, 'decline');
    expect(await offers(r.id)).toHaveLength(3);
    const second = (await offers(r.id)).find(o => o.driverId === b.user.id);
    await service.respond(b.user.id, second.id, 'decline');
    expect((await offers(r.id)).filter(o => o.status === 'pending').map(o => o.driverId)).toEqual([c.user.id]);
  });

  it.each([true, false])('can reach more than 50 drivers without duplicate alerts (immediate=%s)', async immediate => {
    for (let i = 0; i < 52; i++) {
      const d = await driver(15.31 + i * 0.00001); await service.registerNotifications(d.user.id, 2);
    }
    const r = await request(immediate);
    const run = () => immediate ? service['allocate'](r.id) : service.notifyScheduledRequest(r.id);
    await run(); await run(); await run();
    if (immediate) {
      expect(await offers(r.id)).toHaveLength(52);
      for (let i = 0; i < 52; i++) {
        const [offer] = (await offers(r.id)).filter(o => o.status === 'pending');
        expect(offer).toBeDefined();
        await service.respond(offer.driverId, offer.id, 'decline');
      }
      expect(await offers(r.id)).toHaveLength(52);
      expect((await offers(r.id)).every(o => o.status === 'declined')).toBe(true);
    }
    const notifications = await source.query(`SELECT * FROM notifications WHERE data ->> 'tripRequestId' = $1`, [r.id]);
    expect(notifications).toHaveLength(52);
    expect(new Set(notifications.map(n => n.userId)).size).toBe(52);
  }, 30000);

  it.each([true, false])('reaches eligible drivers independently of sound registration (immediate=%s)', async immediate => {
    const clients = [await driver(), await driver(15.312), await driver(15.313), await driver(15.314), await driver(15.315)];
    await source.query('DELETE FROM driver_notification_clients WHERE "userId" = $1', [clients[0].user.id]);
    await service.registerNotifications(clients[2].user.id, 2);
    await service.registerNotifications(clients[3].user.id, 3);
    // Rotation invalidates the previous capability hash, not ordinary delivery.
    await source.getRepository(User).update(clients[4].user.id, { fcmToken: `rotated-${randomUUID()}` });
    const outside = await driver(16.3), incompatible = await driver(15.31, VehicleType.MOTORCYCLE_TWO_WHEELS, 2), stale = await driver();
    await service.setPresence(stale.user.id, { available: false });
    const r = await request(immediate);
    const run = () => immediate ? service['allocate'](r.id) : service.notifyScheduledRequest(r.id);
    await Promise.all([run(), run()]);
    if (immediate) {
      for (const client of clients) {
        const offer = (await offers(r.id)).find(o => o.status === 'pending' && o.driverId === client.user.id);
        expect(offer).toBeDefined();
        await service.respond(offer.driverId, offer.id, 'decline');
      }
    }
    const rows = await source.query('SELECT "userId" FROM notifications WHERE data ->> \'tripRequestId\' = $1', [r.id]);
    expect(rows.map(row => row.userId).sort()).toEqual(clients.map(client => client.user.id).sort());
    for (const excluded of [outside, incompatible, stale]) expect(rows.map(row => row.userId)).not.toContain(excluded.user.id);
    expect(await offers(r.id)).toHaveLength(immediate ? clients.length : 0);
  });

  it('includes just inside 5 km, excludes just outside and ignores former radius overrides', async () => {
    const inside = await driver(), outside = await driver();
    for (const [d, distance] of [[inside, 4999], [outside, 5001]] as const) {
      await source.query(`UPDATE driver_dispatch_presence SET position = ST_Project(
        ST_SetSRID(ST_MakePoint(15.31, -4.3),4326)::geography,$2::double precision,0::double precision)
        WHERE "driverId" = $1`, [d.user.id, distance]);
    }
    const r = await request(); await service['allocate'](r.id);
    expect((await offers(r.id)).map(o => o.driverId)).toEqual([inside.user.id]);
    const overridden = new DriverDispatchService(source, new ConfigService({ DRIVER_DISPATCH_RADIUS_METERS: '20000' }), {} as never);
    expect(overridden['radiusMeters']).toBe(5000);
  });

  it('reminds only after 6 hours, once across workers, resets on fresh GPS and suppresses stale pushes', async () => {
    const d = await driver();
    const queue = () => source.transaction(manager => enqueueStaleLocationReminders(manager));
    expect(await queue()).toBe(0);
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '5 hours 59 minutes',
      "expiresAt" = now() - interval '5 hours' WHERE "driverId" = $1`, [d.user.id]);
    expect(await queue()).toBe(0);
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '6 hours 1 minute' WHERE "driverId" = $1`, [d.user.id]);
    const runs = await Promise.all([queue(), queue()]); expect(runs.reduce((a, b) => a + b)).toBe(1);
    expect(await queue()).toBe(0);
    const [notification] = await source.getRepository(Notification).findBy({ userId: d.user.id });
    expect(notification.data).toMatchObject({ type: 'driver_location_stale', driverId: d.user.id });
    expect(notification.data).not.toHaveProperty('latitude'); expect(notification.data).not.toHaveProperty('ringAlert');
    expect(await isStaleLocationReminderDeliverable(source.manager, notification)).toBe(true);
    await service.recordPosition(d.user.id, { latitude: -4.3, longitude: 15.31, accuracy: 20, recordedAt: new Date().toISOString() });
    expect(await isStaleLocationReminderDeliverable(source.manager, notification)).toBe(false);
    expect(await queue()).toBe(0);
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '7 hours',
      "expiresAt" = now() - interval '6 hours' WHERE "driverId" = $1`, [d.user.id]);
    expect(await queue()).toBe(1);
    expect(await source.getRepository(Notification).countBy({ userId: d.user.id })).toBe(2);
  });

  it('does not remind a passenger, suspended driver, driver without a token or driver on a trip', async () => {
    const riders = [await driver(), await driver(), await driver(), await driver()];
    await source.query(`UPDATE driver_dispatch_presence SET "updatedAt" = now() - interval '7 hours'`);
    await source.getRepository(User).update(riders[0].user.id, { role: UserRole.PASSENGER });
    await source.getRepository(User).update(riders[1].user.id, { status: UserStatus.SUSPENDED });
    await source.getRepository(User).update(riders[2].user.id, { fcmToken: '' });
    const r = await request();
    await source.query(`UPDATE trip_requests SET status = 'driver_selected', "selectedDriverId" = $2 WHERE id = $1`, [r.id, riders[3].user.id]);
    expect(await source.transaction(manager => enqueueStaleLocationReminders(manager))).toBe(0);
  });

  it('refuses destructive rollback with live broadcasts, then restores/reapplies the schema without deleting offers', async () => {
    await driver(); const second = await driver(15.32); const r = await request(); await service['allocate'](r.id);
    await legacyBroadcast(r.id, second);
    const migration = new BroadcastDriverRequests1780000074000(), runner = source.createQueryRunner();
    try {
      await runner.startTransaction();
      await expect(migration.down(runner)).rejects.toThrow('Broadcast invitations still pending');
      await runner.rollbackTransaction();
      expect(await offers(r.id)).toHaveLength(2);
      await source.query(`UPDATE trip_request_dispatch_offers SET status = 'expired' WHERE "requestId" = $1`, [r.id]);
      await runner.startTransaction(); await migration.down(runner); await runner.commitTransaction();
      await runner.startTransaction(); await migration.up(runner); await runner.commitTransaction();
      expect(await offers(r.id)).toHaveLength(2);
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); }
  });
});
