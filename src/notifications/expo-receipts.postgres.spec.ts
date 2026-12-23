import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { DataSource, Repository } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { AddDriverDispatch1780000048000 } from '../database/migrations/1780000048000-AddDriverDispatch';
import { User } from '../users/entities/user.entity';
import { TripRequest } from '../trip-requests/entities/trip-request.entity';
import { RETIRE_REQUEST_NOTIFICATIONS_SQL } from '../trip-requests/dispatch/retire-request-invitations';
import {
  Notification,
  NotificationStatus,
} from './entities/notification.entity';
import { NotificationService } from './notifications.service';
import { saveExpoReceiptResult } from './expo-receipt-result';

const bin = process.env.NOTIFICATIONS_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'N45: late Expo receipts on isolated PostgreSQL, no real push',
  () => {
    jest.setTimeout(90_000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource,
      repository: Repository<Notification>,
      service: NotificationService;
    let fetchSpy: jest.SpiedFunction<typeof fetch>;
    const requestId = randomUUID();
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({ entities: typeOrmEntities });
      await (
        db as unknown as { buildMetadatas(): Promise<void> }
      ).buildMetadatas();
      await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      // This SQL-only dispatch table is absent from entity synchronization.
      // Apply its real migration on the disposable database, never the local app.
      await db.query(
        'ALTER TABLE trip_requests DROP COLUMN "immediateDispatch"',
      );
      await db.transaction((m) =>
        new AddDriverDispatch1780000048000().up(m.queryRunner!),
      );
      repository = db.getRepository(Notification);
      service = new NotificationService(
        { get: () => undefined } as unknown as ConfigService,
        repository,
        db.getRepository(User),
        db.getRepository(TripRequest),
      );
      Object.assign(service, {
        logger: {
          log: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
          debug: jest.fn(),
        },
      });
    });
    afterAll(async () => {
      service?.onModuleDestroy();
      await cluster.stop();
    });
    beforeEach(async () => {
      await db.query('TRUNCATE users, notifications CASCADE');
      // Every HTTP call is intercepted, including accidental send attempts.
      fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(() => {
        throw new Error('Unexpected external call');
      });
    });
    afterEach(() => jest.restoreAllMocks());
    const claim = () =>
      (
        service as unknown as {
          claimExpoPushReceipts(): Promise<Notification[]>;
        }
      ).claimExpoPushReceipts();
    const add = (overrides: Partial<Notification> = {}) =>
      repository.save(
        repository.create({
          eventKey: `synthetic:${randomUUID()}`,
          fcmToken: 'ExpoPushToken[synthetic]',
          title: 'Synthetic',
          body: 'Isolated test only',
          data: { type: 'driver_dispatch_offer', tripRequestId: requestId },
          status: NotificationStatus.SENT,
          messageId: `expo-ticket:${randomUUID()}`,
          createdAt: new Date(Date.now() - 30 * 60_000),
          updatedAt: new Date(Date.now() - 20 * 60_000),
          ...overrides,
        }),
      );
    function receipts(data: Record<string, unknown>) {
      return new Response(JSON.stringify({ data }), { status: 200 });
    }

    it('checks a retired invitation without resending it or making it visible again', async () => {
      const row = await add();
      await db.query(RETIRE_REQUEST_NOTIFICATIONS_SQL, [requestId, true]);
      fetchSpy.mockResolvedValue(
        receipts({ [row.messageId!.slice(12)]: { status: 'ok' } }),
      );
      await service.reconcileExpoPushReceipts();
      expect(await repository.findOneByOrFail({ id: row.id })).toMatchObject({
        isActive: false,
        status: NotificationStatus.SENT,
        messageId: row.messageId!.replace('expo-ticket:', 'expo-receipt-ok:'),
        errorMessage: null,
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [url, options] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://exp.host/--/api/v2/push/getReceipts');
      expect(JSON.parse(options!.body as string)).toEqual({
        ids: [row.messageId!.slice(12)],
      });
      await service.reconcileExpoPushReceipts();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it.each(['ok', 'error', 'missing', 'timeout'])(
      'preserves a concurrent retirement, read receipt and payload change on %s',
      async (outcome) => {
        const row = await add();
        const readAt = new Date('2026-12-15T12:00:00.000Z');
        fetchSpy.mockImplementation(async () => {
          // If receipt checking held its SQL locks over HTTP, this would block.
          await db.query(RETIRE_REQUEST_NOTIFICATIONS_SQL, [requestId, true]);
          await repository.save({
            id: row.id,
            isRead: true,
            readAt,
            data: { type: 'driver_dispatch_offer', retired: true },
          });
          if (outcome === 'timeout') throw new Error('Simulated timeout');
          return receipts(
            outcome === 'missing'
              ? {}
              : {
                  [row.messageId!.slice(12)]: {
                    status: outcome,
                    message: 'Synthetic temporary failure',
                    details: { error: 'MessageRateExceeded' },
                  },
                },
          );
        });
        await service.reconcileExpoPushReceipts();
        expect(await repository.findOneByOrFail({ id: row.id })).toMatchObject({
          isActive: false,
          isRead: true,
          readAt,
          data: { retired: true },
          status:
            outcome === 'error'
              ? NotificationStatus.FAILED
              : NotificationStatus.SENT,
        });
        await service.retryCriticalFinancialNotifications();
        expect(fetchSpy).toHaveBeenCalledTimes(1); // Never retry an expired invitation.
      },
    );

    it.each([false, true])(
      'clears only the rejected token, replacement token=%s',
      async (replaced) => {
        const users = db.getRepository(User),
          oldToken = 'ExpoPushToken[old-synthetic]';
        const owner = await users.save({
          firstName: 'Synthetic',
          lastName: 'Owner',
          fcmToken: oldToken,
        });
        const row = await add({
          userId: owner.id,
          fcmToken: oldToken,
          isActive: false,
        });
        if (replaced)
          await users.update(owner.id, {
            fcmToken: 'ExpoPushToken[new-synthetic]',
          });
        fetchSpy.mockResolvedValue(
          receipts({
            [row.messageId!.slice(12)]: {
              status: 'error',
              details: { error: 'DeviceNotRegistered' },
              message: 'Synthetic invalid token',
            },
          }),
        );
        await service.reconcileExpoPushReceipts();
        expect((await users.findOneByOrFail({ id: owner.id })).fcmToken).toBe(
          replaced ? 'ExpoPushToken[new-synthetic]' : null,
        );
        expect(await repository.findOneByOrFail({ id: row.id })).toMatchObject({
          status: NotificationStatus.FAILED,
          isActive: false,
          pushPermanentFailure: true,
        });
      },
    );

    it('does not let two workers claim the same receipts, and bounds each batch to 100', async () => {
      for (let i = 0; i < 105; i++) await add({ isActive: false });
      const [a, b] = await Promise.all([claim(), claim()]);
      expect(a.length).toBeLessThanOrEqual(100);
      expect(b.length).toBeLessThanOrEqual(100);
      expect(a.length + b.length).toBe(105);
      expect(new Set([...a, ...b].map((n) => n.id)).size).toBe(105);
      expect(await claim()).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('recovers an abandoned lease, rejecting its old completion and a replaced ticket', async () => {
      const row = await add({
        errorMessage: 'EXPO_RECEIPT_CHECKING',
        isActive: false,
      });
      const [old] = await claim();
      await db.query(
        'UPDATE notifications SET "updatedAt"=now()-interval \'16 minutes\' WHERE id=$1',
        [row.id],
      );
      const [current] = await claim();
      expect(current.errorMessage).not.toBe(old.errorMessage);
      expect(
        await saveExpoReceiptResult(repository, old, {
          status: 'confirmed',
          receiptId: 'old',
        }),
      ).toBe(false);
      await repository.update(row.id, { messageId: 'expo-ticket:new-ticket' });
      expect(
        await saveExpoReceiptResult(repository, current, {
          status: 'failed',
          message: 'stale',
          invalidToken: true,
        }),
      ).toBe(false);
      expect(await repository.findOneByOrFail({ id: row.id })).toMatchObject({
        messageId: 'expo-ticket:new-ticket',
        isActive: false,
      });
    });

    it('keeps the delay and 24-hour window and never claims failed, pending or confirmed sends', async () => {
      await add({ updatedAt: new Date() });
      await add({ createdAt: new Date(Date.now() - 25 * 3600_000) });
      await add({ status: NotificationStatus.FAILED });
      await add({ status: NotificationStatus.PENDING });
      await add({ messageId: 'expo-receipt-ok:confirmed' });
      await add({ eventKey: null, data: { type: 'untracked-routine' } });
      const eligible = await add({ isActive: false });
      expect((await claim()).map((n) => n.id)).toEqual([eligible.id]);
    });

    it('a stale provider failure cannot invalidate the account token after losing its receipt lease', async () => {
      const users = db.getRepository(User),
        token = 'ExpoPushToken[owned-synthetic]';
      const owner = await users.save({
        firstName: 'Synthetic',
        lastName: 'Owner',
        fcmToken: token,
      });
      const row = await add({ userId: owner.id, fcmToken: token });
      fetchSpy.mockImplementation(async () => {
        await repository.update(row.id, {
          errorMessage: 'EXPO_RECEIPT_CHECKING:replacement',
        });
        return receipts({
          [row.messageId!.slice(12)]: {
            status: 'error',
            details: { error: 'DeviceNotRegistered' },
          },
        });
      });
      await service.reconcileExpoPushReceipts();
      expect((await users.findOneByOrFail({ id: owner.id })).fcmToken).toBe(
        token,
      );
      expect(await repository.findOneByOrFail({ id: row.id })).toMatchObject({
        status: NotificationStatus.SENT,
        errorMessage: 'EXPO_RECEIPT_CHECKING:replacement',
      });
    });
  },
);
