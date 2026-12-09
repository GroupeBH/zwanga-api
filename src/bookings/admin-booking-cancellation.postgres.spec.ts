import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { Booking } from './entities/booking.entity';
import { Trip } from '../trips/entities/trip.entity';
import { User } from '../users/entities/user.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { TypeOrmBookingCancellationRepository } from './repositories/typeorm-booking-cancellation.repository';

const bin = process.env.SECURITY_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('admin booking removal on isolated PostgreSQL', () => {
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  let repository: TypeOrmBookingCancellationRepository;
  const admin = randomUUID(), passenger = randomUUID(), driver = randomUUID();
  const trip = randomUUID(), booking = randomUUID(), other = randomUUID();
  const bool = { type: Boolean, default: false };
  const time = { type: 'timestamptz' as const, nullable: true };
  beforeAll(async () => {
    const base = await cluster.start();
    db = await new DataSource({ ...base.options, synchronize: true, entities: [
      new EntitySchema({ name: 'User', target: User, tableName: 'users', columns: {
        id: { type: 'uuid', primary: true }, role: { type: String }, status: { type: String },
        isActive: { type: Boolean, default: true }, deletedAt: time,
      } }),
      new EntitySchema({ name: 'Trip', target: Trip, tableName: 'trips', columns: {
        id: { type: 'uuid', primary: true }, driverId: { type: 'uuid' }, tripRequestId: { type: String, nullable: true },
        departureLocation: { type: String }, arrivalLocation: { type: String },
      } }),
      new EntitySchema({ name: 'Booking', target: Booking, tableName: 'bookings', columns: {
        id: { type: 'uuid', primary: true }, tripId: { type: 'uuid' }, passengerId: { type: 'uuid' },
        status: { type: String }, numberOfSeats: { type: Number, default: 1 }, cancelledAt: time,
        pickedUp: bool, droppedOff: bool, pickedUpConfirmedByPassenger: bool, droppedOffConfirmedByPassenger: bool,
        pickedUpAt: time, pickedUpConfirmedAt: time, droppedOffAt: time, droppedOffConfirmedAt: time,
        rideDeclarations: { type: 'jsonb', default: () => "'{}'::jsonb", select: false },
      } }),
      new EntitySchema({ name: 'Notification', target: Notification, tableName: 'notifications', columns: {
        id: { type: 'uuid', primary: true, generated: 'uuid' }, eventKey: { type: String, unique: true },
        userId: { type: 'uuid' }, title: { type: String }, body: { type: String },
        data: { type: 'jsonb' }, fcmToken: { type: String }, status: { type: String },
        isAutomatic: bool, errorMessage: { type: String, nullable: true },
      } }),
    ] }).initialize();
    repository = new TypeOrmBookingCancellationRepository(db.getRepository(Booking));
  }, 90000);
  afterAll(async () => { if (db?.isInitialized) await db.destroy(); await cluster.stop(); });
  beforeEach(async () => {
    await db.query('TRUNCATE notifications, bookings, trips, users');
    await db.getRepository(User).save({ id: admin, role: 'admin', status: 'active' } as User);
    await db.getRepository(Trip).save({ id: trip, driverId: driver, departureLocation: 'Gombe', arrivalLocation: 'Limete' });
    await db.getRepository(Booking).save([
      { id: booking, tripId: trip, passengerId: passenger, status: 'accepted' },
      { id: other, tripId: trip, passengerId: randomUUID(), status: 'accepted' },
    ] as Booking[]);
  });
  const load = () => db.getRepository(Booking).findOneByOrFail({ id: booking });

  it.each(['admin', 'super_admin'])('retains the booking and creates exactly two attributed notifications for %s', async role => {
    await db.query('UPDATE users SET role=$1 WHERE id=$2', [role, admin]);
    await repository.cancelAsAdminBeforePickup(booking, admin);
    expect(await load()).toMatchObject({ status: 'cancelled', cancelledAt: expect.any(Date) });
    expect((await db.getRepository(Booking).findOneByOrFail({ id: other })).status).toBe('accepted');
    const notifications = await db.getRepository(Notification).find();
    expect(notifications).toHaveLength(2);
    expect(new Set(notifications.map(n => n.userId))).toEqual(new Set([driver, passenger]));
    for (const n of notifications) {
      expect(n).toMatchObject({ status: 'pending', fcmToken: '', data: {
        bookingId: booking, tripId: trip, cancelledBy: 'admin', adminId: admin, type: 'booking_status', status: 'cancelled',
      } });
      expect(n.body).toContain('administrateur');
    }
  });
  it.each(['pending', 'accepted'])('handles %s bookings on request-linked trips', async status => {
    await db.query('UPDATE trips SET "tripRequestId"=$1', [randomUUID()]);
    await db.query('UPDATE bookings SET status=$1 WHERE id=$2', [status, booking]);
    await repository.cancelAsAdminBeforePickup(booking, admin);
    expect((await load()).status).toBe('cancelled');
  });
  it.each(['driver', 'passenger', 'marketer'])('rejects %s even if calling the repository directly', async role => {
    await db.query('UPDATE users SET role=$1', [role]);
    await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toMatchObject({ status: 403 });
    expect((await load()).status).toBe('accepted');
    expect(await db.getRepository(Notification).count()).toBe(0);
  });
  it.each(['inactive', 'suspended', 'deleted'])('rejects unavailable admins: %s', async state => {
    await db.query('UPDATE users SET status=$1,"isActive"=$2,"deletedAt"=$3',
      [state === 'deleted' ? 'active' : state, state !== 'inactive', state === 'deleted' ? new Date() : null]);
    await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toMatchObject({ status: 403 });
  });
  it.each(['completed', 'cancelled', 'rejected', 'expired', 'no_show', 'boarding_uncertain'])('does not remove %s bookings', async status => {
    await db.query('UPDATE bookings SET status=$1 WHERE id=$2', [status, booking]);
    await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toMatchObject({ status: 400 });
    expect(await db.getRepository(Notification).count()).toBe(0);
  });
  it.each(['pickedUp', 'droppedOff', 'pickedUpConfirmedByPassenger', 'droppedOffConfirmedByPassenger',
    'pickedUpAt', 'droppedOffAt', 'pickedUpConfirmedAt', 'droppedOffConfirmedAt'])('blocks %s under the transaction lock', async field => {
    // Identifiers come only from the fixed test cases above, never from an API.
    await db.query(`UPDATE bookings SET "${field}"=$1 WHERE id=$2`, [field.endsWith('At') ? new Date() : true, booking]);
    await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toMatchObject({ response: { code: 'BOOKING_ALREADY_BOARDED' } });
    expect(await db.getRepository(Notification).count()).toBe(0);
  });
  it.each(['pickup', 'dropoff'])('blocks hidden %s declarations', async stage => {
    await db.query('UPDATE bookings SET "rideDeclarations"=$1 WHERE id=$2', [{ [stage]: { passenger: { decision: 'confirm' } } }, booking]);
    await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toMatchObject({ response: { code: 'BOOKING_ALREADY_BOARDED' } });
  });
  it('rolls back cancellation if either notification cannot be persisted', async () => {
    await db.query(`ALTER TABLE notifications ADD CONSTRAINT synthetic_failure CHECK (data->>'role' <> 'driver')`);
    try {
      await expect(repository.cancelAsAdminBeforePickup(booking, admin)).rejects.toThrow();
      expect((await load()).status).toBe('accepted');
      expect(await db.getRepository(Notification).count()).toBe(0);
    } finally { await db.query('ALTER TABLE notifications DROP CONSTRAINT synthetic_failure'); }
  });
  it('serializes simultaneous removal attempts without duplicate notifications', async () => {
    const results = await Promise.allSettled([
      repository.cancelAsAdminBeforePickup(booking, admin), repository.cancelAsAdminBeforePickup(booking, admin),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.getRepository(Notification).count()).toBe(2);
  });
  it('does not cancel after a concurrent boarding holding the same trip -> booking locks', async () => {
    const runner = db.createQueryRunner();
    await runner.connect(); await runner.startTransaction();
    try {
      await runner.manager.findOne(Trip, { where: { id: trip }, lock: { mode: 'pessimistic_write' } });
      await runner.query('UPDATE bookings SET "pickedUp"=true WHERE id=$1', [booking]);
      const cancelled = repository.cancelAsAdminBeforePickup(booking, admin);
      const assertion = expect(cancelled).rejects.toMatchObject({ response: { code: 'BOOKING_ALREADY_BOARDED' } });
      await runner.commitTransaction(); await assertion;
      expect((await load()).status).toBe('accepted');
      expect(await db.getRepository(Notification).count()).toBe(0);
    } finally { if (runner.isTransactionActive) await runner.rollbackTransaction(); await runner.release(); }
  });
});
