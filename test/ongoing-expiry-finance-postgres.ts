import { randomUUID } from 'node:crypto';
import { DataSource, EntitySchema } from 'typeorm';
import { Notification } from '../src/notifications/entities/notification.entity';
import { OngoingTripExpiry1780000155000 } from '../src/database/migrations/1780000155000-OngoingTripExpiry';
import { TripLifecycleGuards1780000171000 } from '../src/database/migrations/1780000171000-TripLifecycleGuards';
import { TypeOrmOngoingTripExpiryRepository } from '../src/trips/ongoing-expiry/typeorm-ongoing-trip-expiry.repository';

/** Last group in driver-finance-postgres: keeps the real cash, credit, asset and
 * exception migrations installed by preceding groups. Never an application DB. */
export function ongoingExpiryFinanceCases(
  getDb: () => DataSource,
  driver: string,
  trip: string,
) {
  describe('ongoing expiry with real financial triggers', () => {
    let repository: TypeOrmOngoingTripExpiryRepository;
    const query = (sql: string, args: unknown[] = []) =>
      getDb().query(sql, args);
    const now = new Date('2026-12-14T12:00:00Z');
    beforeAll(async () => {
      const db = getDb();
      db.setOptions({
        entities: [
          new EntitySchema<any>({
            name: 'Notification',
            target: Notification,
            tableName: 'notifications',
            columns: {
              id: { type: 'uuid', primary: true, generated: 'uuid' },
              eventKey: { type: 'text', unique: true },
              userId: { type: 'uuid' },
              title: { type: 'text' },
              body: { type: 'text' },
              data: { type: 'jsonb' },
              fcmToken: { type: 'text' },
              isAutomatic: { type: 'boolean' },
              status: { type: 'text' },
              errorMessage: { type: 'text', nullable: true },
            },
          }),
        ],
      });
      await (db as any).buildMetadatas();
      // Extend the existing financial fixture, never replace its triggers.
      await query(`CREATE EXTENSION postgis;
        CREATE TYPE trips_status_enum AS ENUM ('upcoming','ongoing','completed','cancelled');
        ALTER TABLE trips ALTER COLUMN "tripRequestId" TYPE varchar USING "tripRequestId"::text,
          ADD COLUMN IF NOT EXISTS "departureDate" timestamp, ADD COLUMN IF NOT EXISTS "startedAt" timestamp,
          ADD COLUMN IF NOT EXISTS "completedAt" timestamp, ADD COLUMN IF NOT EXISTS "departurePoint" geography(Point,4326),
          ADD COLUMN IF NOT EXISTS "arrivalPoint" geography(Point,4326), ADD COLUMN IF NOT EXISTS "updatedAt" timestamp DEFAULT now();
        ALTER TABLE bookings ADD COLUMN IF NOT EXISTS "pickedUpAt" timestamp,
          ADD COLUMN IF NOT EXISTS "pickedUpConfirmedByPassenger" boolean DEFAULT false,
          ADD COLUMN IF NOT EXISTS "pickedUpConfirmedAt" timestamp,
          ADD COLUMN IF NOT EXISTS "droppedOffConfirmedByPassenger" boolean DEFAULT false,
          ADD COLUMN IF NOT EXISTS "droppedOffConfirmedAt" timestamp,
          ADD COLUMN IF NOT EXISTS "paymentTransactionId" uuid,
          ADD COLUMN IF NOT EXISTS "paymentReference" text,
          ADD COLUMN IF NOT EXISTS "arrivalPrompt" jsonb,
          ADD COLUMN IF NOT EXISTS "updatedAt" timestamp DEFAULT now();`);
      await db.transaction((m) =>
        new OngoingTripExpiry1780000155000().up(m.queryRunner!),
      );
      await db.transaction(m => new TripLifecycleGuards1780000171000().up(m.queryRunner!));
      repository = new TypeOrmOngoingTripExpiryRepository(db);
    });
    beforeEach(async () => {
      await query('UPDATE financial_rollout SET enabled=true');
      await query(
        `UPDATE trips SET status='ongoing',"startedAt"=$2,"departureDate"=$2,
        "acceptedPaymentModes"=ARRAY['cash','points','electronic'],
        "departurePoint"=ST_GeogFromText('POINT(15.30 -4.30)'),
        "arrivalPoint"=ST_GeogFromText('POINT(15.31 -4.31)') WHERE id=$1`,
        [trip, new Date(now.getTime() - 25 * 3600000)],
      );
    });
    async function book(
      boarded: boolean,
      mode = 'cash',
      payment = 'not_required',
    ) {
      const passenger = randomUUID(),
        id = randomUUID();
      await query('INSERT INTO users(id,phone) VALUES($1,$2)', [
        passenger,
        `test-${passenger}`,
      ]);
      await query(
        `INSERT INTO bookings(id,"tripId","passengerId",status,"paymentMode","paymentAmount",
        "paymentStatus","cashCommissionTokenValue","cashCommissionPolicyVersion","pickedUp","droppedOff")
        VALUES($1,$2,$3,'pending',$4,1000,$5,10,2,false,false)`,
        [id, trip, passenger, mode, payment],
      );
      await query(
        `UPDATE bookings SET status='accepted',"pickedUp"=$2 WHERE id=$1`,
        [id, boarded],
      );
      return id;
    }
    const finance = () =>
      query(`SELECT
      (SELECT jsonb_agg(to_jsonb(w) ORDER BY id) FROM wallet_accounts w) wallets,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM wallet_ledger_entries l) ledger,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY "bookingId") FROM cash_commissions c) commissions,
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY "journeyId") FROM driver_cash_credit_trips c) credits`);

    it.each(['wallet', 'six-trip credit'])(
      'preserves a boarded cash reservation and its %s',
      async (funding) => {
        if (funding === 'six-trip credit')
          await query(
            'UPDATE wallet_accounts SET balance=0,"withdrawableBalance"=0 WHERE "userId"=$1',
            [driver],
          );
        const id = await book(true);
        const [candidate] = await repository.claim(now);
        const before = await finance();
        expect(
          (
            await query(
              'SELECT state FROM cash_commissions WHERE "bookingId"=$1',
              [id],
            )
          )[0].state,
        ).toBe('reserved');
        expect(await repository.expire(candidate, 12000, now)).toBe(false);
        expect(await finance()).toEqual(before);
        expect(
          (await query('SELECT status FROM bookings WHERE id=$1', [id]))[0]
            .status,
        ).toBe('accepted');
        expect(
          (await query('SELECT status FROM trips WHERE id=$1', [trip]))[0]
            .status,
        ).toBe('ongoing');
      },
    );
    it.each(['initiated', 'succeeded'])(
      'preserves %s electronic payment and all ledgers',
      async (status) => {
        await book(false, 'electronic', status);
        const [candidate] = await repository.claim(now);
        const before = await finance();
        expect(await repository.expire(candidate, 12000, now)).toBe(false);
        expect(await finance()).toEqual(before);
      },
    );
    it('releases only an unboarded cash hold without capture, refund or new earnings', async () => {
      const id = await book(false);
      const [candidate] = await repository.claim(now);
      const before = await query(
        'SELECT balance,"withdrawableBalance" FROM wallet_accounts WHERE "userId"=$1',
        [driver],
      );
      expect(await repository.expire(candidate, 12000, now)).toBe(true);
      expect(
        (
          await query(
            'SELECT state,"reservedTokens","debtTokens" FROM cash_commissions WHERE "bookingId"=$1',
            [id],
          )
        )[0],
      ).toMatchObject({
        state: 'released',
        reservedTokens: '0.00',
        debtTokens: '0.00',
      });
      expect(
        await query(
          'SELECT balance,"withdrawableBalance" FROM wallet_accounts WHERE "userId"=$1',
          [driver],
        ),
      ).toEqual(before);
      expect(await query('SELECT * FROM wallet_ledger_entries')).toHaveLength(
        0,
      );
      expect(await query('SELECT * FROM driver_earnings')).toHaveLength(0);
    });
  });
}
