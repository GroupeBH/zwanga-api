import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../../test/isolated-postgres';
import { BookingDestinationChanges1780000152000 } from '../../database/migrations/1780000152000-BookingDestinationChanges';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('booking destination change migration on disposable PostgreSQL', () => {
  const cluster = new IsolatedPostgres(bin!);
  const migration = new BookingDestinationChanges1780000152000();
  let db: DataSource;
  const ids = { booking: randomUUID(), trip: randomUUID(), passenger: randomUUID(), driver: randomUUID() };
  const insert = (overrides: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      bookingId: ids.booking, tripId: ids.trip, passengerId: ids.passenger, driverId: ids.driver,
      previousDestinationPoint: 'SRID=4326;POINT(15.32 -4.33)', proposedDestination: 'Limete',
      proposedDestinationPoint: 'SRID=4326;POINT(15.34 -4.35)', quoteLocation: 'SRID=4326;POINT(15.3 -4.32)',
      quoteLocationUpdatedAt: new Date(), previousGrossAmount: 10000, previousPassengerAmount: 10000,
      proposedGrossAmount: 15000, proposedPassengerAmount: 15000, proposedSubsidyAmount: 0, pricePerKilometer: 1000,
      originalRouteMeters: 10000, travelledRouteMeters: 4000, oldRemainingRouteMeters: 6000,
      newRemainingRouteMeters: 11000, proposedRouteMeters: 15000, expiresAt: new Date(), ...overrides,
    };
    const keys = Object.keys(row);
    return db.query(
      `INSERT INTO booking_destination_changes (${keys.map(key => `"${key}"`).join(',')}) VALUES (${keys.map((_, index) => `$${index + 1}`).join(',')})`,
      keys.map(key => row[key]),
    );
  };
  beforeAll(async () => {
    db = await cluster.start();
    await db.query(`CREATE EXTENSION IF NOT EXISTS postgis;
      CREATE TABLE users (id uuid PRIMARY KEY); CREATE TABLE trips (id uuid PRIMARY KEY); CREATE TABLE bookings (id uuid PRIMARY KEY)`);
    await db.query('INSERT INTO users VALUES ($1), ($2)', [ids.passenger, ids.driver]);
    await db.query('INSERT INTO trips VALUES ($1)', [ids.trip]);
    await db.query('INSERT INTO bookings VALUES ($1)', [ids.booking]);
    const runner = db.createQueryRunner();
    await migration.up(runner);
    await runner.release();
  }, 90000);
  afterAll(async () => { await cluster.stop(); }, 45000);

  it('allows a single pending request per booking and keeps the history', async () => {
    await insert();
    await expect(insert()).rejects.toThrow('IDX_booking_destination_changes_one_pending');
    await db.query(`UPDATE booking_destination_changes SET status = 'rejected'`);
    await insert();
    expect(await db.query('SELECT status FROM booking_destination_changes ORDER BY status')).toEqual([{ status: 'pending_driver' }, { status: 'rejected' }]);
  });
  it('rejects amounts that do not add up, unknown statuses and other currencies', async () => {
    await db.query('TRUNCATE booking_destination_changes');
    await expect(insert({ proposedSubsidyAmount: 500 })).rejects.toThrow('check');
    await expect(insert({ status: 'applied' })).rejects.toThrow('check');
    await expect(insert({ currency: 'USD' })).rejects.toThrow('check');
    await expect(insert({ previousPassengerAmount: 12000 })).rejects.toThrow('check');
  });
  it('follows the booking and can be rolled back', async () => {
    await insert();
    await db.query('TRUNCATE bookings CASCADE');
    expect(await db.query('SELECT 1 FROM booking_destination_changes')).toEqual([]);
    const runner = db.createQueryRunner();
    await migration.down(runner);
    await runner.release();
    expect(await db.query(`SELECT to_regclass('booking_destination_changes') AS name`)).toEqual([{ name: null }]);
  });
});
