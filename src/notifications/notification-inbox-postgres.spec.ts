import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { TripRequest } from '../trip-requests/entities/trip-request.entity';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { Notification } from './entities/notification.entity';
import { NotificationService } from './notifications.service';

// Fresh loopback database only: never reads .env or an application database URL.
const bin = process.env.NOTIFICATIONS_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'notification inbox UUID and field-alert access',
  () => {
    jest.setTimeout(90000);
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource;
    let inbox: NotificationService;

    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({ entities: typeOrmEntities });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      inbox = new NotificationService(
        new ConfigService(),
        db.getRepository(Notification),
        db.getRepository(User),
        db.getRepository(TripRequest),
      );
    });
    beforeEach(() => db.query('TRUNCATE users CASCADE'));
    afterAll(async () => {
      inbox?.onModuleDestroy();
      await cluster.stop();
    });

    const cases = [
      {
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
        isActive: true,
        allowed: true,
      },
      {
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        isActive: true,
        allowed: true,
      },
      {
        role: UserRole.PASSENGER,
        status: UserStatus.ACTIVE,
        isActive: true,
        allowed: false,
      },
      {
        role: UserRole.DRIVER,
        status: UserStatus.ACTIVE,
        isActive: true,
        allowed: false,
      },
      {
        role: UserRole.MARKETER,
        status: UserStatus.ACTIVE,
        isActive: true,
        allowed: false,
      },
      {
        role: UserRole.ADMIN,
        status: UserStatus.SUSPENDED,
        isActive: true,
        allowed: false,
      },
      {
        role: UserRole.ADMIN,
        status: UserStatus.INACTIVE,
        isActive: true,
        allowed: false,
      },
      {
        role: UserRole.SUPER_ADMIN,
        status: UserStatus.ACTIVE,
        isActive: false,
        allowed: false,
      },
    ];

    it.each(cases)(
      '$role / $status / isActive=$isActive filters pages and unread counts',
      async ({ role, status, isActive, allowed }) => {
        const users = db.getRepository(User);
        const owner = await users.save({
          firstName: 'Synthetic',
          lastName: 'Viewer',
          role,
          status,
          isActive,
        });
        const other = await users.save({
          firstName: 'Synthetic',
          lastName: 'Other',
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE,
        });
        const notifications = db.getRepository(Notification);
        const notice = (
          userId: string,
          type: string,
          day: number,
          isRead = false,
          active = true,
        ) =>
          notifications.save({
            userId,
            fcmToken: 'synthetic-inbox-token',
            title: 'Test',
            body: 'Test',
            data: { type },
            isRead,
            isActive: active,
            createdAt: new Date(Date.UTC(2026, 11, day)),
          });
        const ordinary = await notice(owner.id, 'maintenance', 1);
        const read = await notice(owner.id, 'field_request_created', 2, true);
        const unread = await notice(owner.id, 'field_request_created', 3);
        await notice(owner.id, 'field_request_created', 4, false, false);
        await notice(other.id, 'field_request_created', 5);

        for (const scope of ['all', 'critical'] as const) {
          const first = await inbox.findAllByUser(owner.id, {
            scope,
            limit: 1,
          });
          expect(first).toMatchObject({
            total: allowed ? 3 : 1,
            unreadCount: allowed ? 2 : 1,
          });
          expect(first.notifications.map((n) => n.id)).toEqual([
            allowed ? unread.id : ordinary.id,
          ]);
          const second = await inbox.findAllByUser(owner.id, {
            scope,
            limit: 1,
            offset: 1,
          });
          expect(second).toMatchObject({
            total: first.total,
            unreadCount: first.unreadCount,
          });
          expect(second.notifications.map((n) => n.id)).toEqual(
            allowed ? [read.id] : [],
          );
          const all = await inbox.findAllByUser(owner.id, { scope });
          expect(all.notifications.map((n) => n.id)).toEqual(
            allowed ? [unread.id, read.id, ordinary.id] : [ordinary.id],
          );
        }

        if (allowed) {
          await users.update(owner.id, { role: UserRole.PASSENGER });
          expect(await inbox.findAllByUser(owner.id)).toMatchObject({
            total: 1,
            unreadCount: 1,
          });
        }
      },
    );
  },
);
