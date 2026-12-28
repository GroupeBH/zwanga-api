import { NotificationStatus } from './entities/notification.entity';
import { NotificationService } from './notifications.service';
import { TripRequestStatus } from '../trip-requests/entities/trip-request.entity';
import { FirebaseDeliveryError } from './firebase-delivery-error';
import * as boundedFirebase from './bounded-firebase-send';

describe('NotificationService critical push reliability', () => {
  const services: NotificationService[] = [];
  const buildService = (capacity: unknown = 5) => {
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      setLock: jest.fn().mockReturnThis(),
      setOnLocked: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
    };
    const transactionalRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
      save: jest.fn((value: unknown) => Promise.resolve(value)),
    };
    const manager = {
      getRepository: jest.fn().mockReturnValue(transactionalRepository),
    };
    const notificationRepository = {
      // Share the row source with the legacy critical-retry builder. SQL policy
      // and atomicity are tested against real PostgreSQL in the queue suite.
      query: jest.fn(async (_sql: string, parameters: any[]) => {
        queryBuilder.take(parameters[1]);
        const rows: any[] = await queryBuilder.getMany();
        for (const row of rows) {
          row.status = NotificationStatus.PENDING;
          row.errorMessage = `${parameters[2]}:${row.id}`;
        }
        return rows;
      }),
      create: jest.fn((value: Record<string, unknown>) => ({
        id: 'notification-1',
        messageId: null,
        errorMessage: null,
        ...value,
      })),
      save: jest.fn((value: unknown) => Promise.resolve(value)),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      manager: {
        query: jest.fn().mockResolvedValue([]),
        transaction: jest.fn(
          (work: (transactionManager: typeof manager) => Promise<unknown>) =>
            work(manager),
        ),
      },
    };
    const userRepository = {
      query: jest.fn(),
      count: jest.fn().mockResolvedValue(1),
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    // Reuse mutable recipient fixtures; the one-statement SQL and fresh ownership
    // semantics are covered by transactional-push-queue.postgres.spec.ts.
    userRepository.query.mockImplementation(async (_sql, [id]) => {
      const owner = await userRepository.findOne({ where: { id } });
      return owner ? [{ ...owner, hasExclusivePushToken: await userRepository.count() === 1 }] : [];
    });
    const tripRequestRepository = {
      findOne: jest.fn(),
    };
    const configService = { get: jest.fn((key: string) => key === 'URGENT_PUSH_WORKERS' ? capacity : undefined) };
    const service = new NotificationService(
      configService as any,
      notificationRepository as any,
      userRepository as any,
      tripRequestRepository as any,
    );
    services.push(service);

    return {
      service,
      notificationRepository,
      userRepository,
      tripRequestRepository,
      queryBuilder,
      transactionalRepository,
    };
  };

  afterEach(() => {
    for (const service of services.splice(0)) service.onModuleDestroy();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('synthetic slow-provider burst: eight bounded slots start 16 alerts before their 40s deadlines', async () => {
    jest.useFakeTimers();
    const f = buildService(undefined);
    const waiting = Array.from({ length: 16 }, (_, i) => ({ id: String(i), createdAt: new Date(), data: { type: i % 2 ? 'trip_request_nearby' : 'driver_dispatch_offer' } }));
    f.queryBuilder.getMany.mockImplementation(async () => waiting.splice(0, Number(f.queryBuilder.take.mock.lastCall![0])) as never[]);
    jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    const started: number[] = [], start = Date.now(); let active = 0, peak = 0;
    jest.spyOn(f.service as any, 'deliverSavedNotification').mockImplementation(async () => {
      active++; peak = Math.max(peak, active); started.push(Date.now() - start);
      await new Promise(resolve => setTimeout(resolve, 15_000)); active--; return true;
    });
    // undefined selects the default, not the fixture's explicit legacy capacity.
    (f.service as any).configService.get.mockReturnValue(undefined);
    const first = f.service.dispatchUrgentNotifications();
    await jest.advanceTimersByTimeAsync(15_000); await first;
    const second = f.service.dispatchUrgentNotifications();
    await jest.advanceTimersByTimeAsync(15_000); await second;
    expect(started).toHaveLength(16); expect(peak).toBe(8);
    expect(Math.max(...started)).toBe(15_000);
    expect(f.notificationRepository.query).toHaveBeenCalledWith(
      expect.stringContaining('ORDER BY notification."createdAt", notification.id'), expect.any(Array));
    // Completion schedules one coalesced check for newly available work.
    await jest.advanceTimersByTimeAsync(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  const expectClaimedResult = (
    repository: ReturnType<typeof buildService>['notificationRepository'],
    id: string,
    result: Record<string, unknown>,
  ) => {
    expect(repository.update).toHaveBeenCalledWith(
      {
        id,
        status: NotificationStatus.PENDING,
        errorMessage: expect.stringMatching(/^TRANSACTIONAL_PUSH_CLAIMED:/),
      },
      expect.objectContaining(result),
    );
    expect(repository.save).not.toHaveBeenCalled();
  };

  it.each([false, true])('push delivery never owns the independent realtime lane, provider failure=%s', async failure => {
    const f = buildService();
    const publish = jest.fn(); Object.assign(f.service, { rideAlerts: { publish } });
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'synthetic-device' });
    const send = jest.spyOn(f.service as any, 'sendFirebaseNotification');
    if (failure) send.mockRejectedValue(new Error('synthetic provider unavailable'));
    else send.mockResolvedValue('synthetic-message');
    f.notificationRepository.save.mockImplementation(async value => {
      expect(publish).not.toHaveBeenCalled(); return value;
    });
    const item = { id: 'n', userId: 'driver', title: 'Test', body: 'Test', createdAt: new Date(),
      data: { type: 'new_booking', bookingId: 'b', driverId: 'driver' }, status: NotificationStatus.PENDING };
    expect(await (f.service as any).deliverSavedNotification(item)).toBe(!failure);
    expect(item.status).toBe(failure ? NotificationStatus.FAILED : NotificationStatus.SENT);
    expect(publish).not.toHaveBeenCalled();
  });

  it('drains a 50-driver broadcast in one tick with at most five sends in flight', async () => {
    const f = buildService();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    for (let batch = 0; batch < 10; batch++) {
      f.queryBuilder.getMany.mockResolvedValueOnce(Array.from({ length: 5 }, (_, index) => ({ id: `${batch}:${index}` })) as never[]);
    }
    jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    let active = 0, peak = 0;
    const delivery = jest.spyOn(f.service as any, 'deliverSavedNotification').mockImplementation(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setImmediate(resolve));
      active--; return true;
    });
    await f.service.dispatchUrgentNotifications();
    expect(delivery).toHaveBeenCalledTimes(50);
    expect(peak).toBe(5);
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(11);
    expect(f.queryBuilder.take.mock.calls.every(([size]) => size === 5)).toBe(true);
  });

  it('bounds a continuously full urgent queue to twenty five-item batches per tick', async () => {
    const f = buildService();
    jest.spyOn(Date, 'now').mockReturnValue(Date.now());
    f.queryBuilder.getMany.mockResolvedValue(Array.from({ length: 5 }, (_, index) => ({ id: String(index) })) as never[]);
    jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    const delivery = jest.spyOn(f.service as any, 'deliverSavedNotification').mockResolvedValue(true);
    await f.service.dispatchUrgentNotifications();
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(20);
    expect(delivery).toHaveBeenCalledTimes(100);
    expect(f.queryBuilder.take.mock.calls.every(([size]) => size === 5)).toBe(true);
  });

  it('does not claim another urgent batch after the two-second drain budget', async () => {
    const f = buildService();
    let now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    f.queryBuilder.getMany.mockResolvedValue(Array.from({ length: 5 }, (_, index) => ({ id: String(index) })) as never[]);
    jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    const delivery = jest.spyOn(f.service as any, 'deliverSavedNotification').mockImplementation(async () => {
      now += 500;
      return true;
    });
    await f.service.dispatchUrgentNotifications();
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(1);
    expect(delivery).toHaveBeenCalledTimes(5);
    expect((f.service as any).urgentWorkers).toBe(0);
  });

  it('reuses free urgent slots while another urgent send remains unresolved', async () => {
    const f = buildService();
    let resolveSlow!: (value: boolean) => void;
    const slow = new Promise<boolean>(resolve => { resolveSlow = resolve; });
    const rows = Array.from({ length: 5 }, (_, index) => ({ id: String(index), data: { type: 'new_booking' } }));
    f.queryBuilder.getMany.mockResolvedValueOnce(rows as never[]).mockResolvedValueOnce([{ id: 'next' }] as never[]);
    jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    const delivery = jest.spyOn(f.service as any, 'deliverSavedNotification').mockImplementation((...args: any[]) => args[0].id === '0' ? slow : Promise.resolve(true));
    const first = f.service.dispatchUrgentNotifications();
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect((f.service as any).urgentWorkers).toBe(1);
      expect(delivery).toHaveBeenCalledWith(expect.objectContaining({ id: '4' }), true);
      await f.service.dispatchUrgentNotifications();
      expect(delivery).toHaveBeenCalledWith(expect.objectContaining({ id: 'next' }), true);
      expect(f.queryBuilder.take).toHaveBeenLastCalledWith(4);
    } finally {
      resolveSlow(true);
      await first;
    }
    expect((f.service as any).urgentWorkers).toBe(0);
  });

  it('releases the urgent claim gate when the database claim fails', async () => {
    const f = buildService();
    f.queryBuilder.getMany.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce([]);
    await expect(f.service.dispatchUrgentNotifications()).rejects.toThrow('unavailable');
    await expect(f.service.dispatchUrgentNotifications()).resolves.toBeUndefined();
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(2);
  });

  it('does not deliver private messages while an old duplicated push token has ambiguous ownership', async () => {
    const f = buildService();
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'ExpoPushToken[shared]' });
    f.userRepository.count.mockResolvedValue(2);
    const fetchSpy = jest.spyOn(global, 'fetch');
    expect(await (f.service as any).deliverSavedNotification({ id: 'saved', userId: 'a' })).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(f.notificationRepository.save).toHaveBeenCalledWith(expect.objectContaining({ errorMessage: 'PUSH_TOKEN_OWNERSHIP_AMBIGUOUS' }));
  });

  it('delivers urgent invitations while the ordinary lane is still busy', async () => {
    const f = buildService(); let finishRegular!: (rows: never[]) => void;
    const urgent = { id: 'urgent', eventKey: 'booking:b:new', userId: 'driver',
      status: NotificationStatus.PENDING, data: { type: 'new_booking', bookingId: 'b' } };
    f.queryBuilder.getMany.mockImplementationOnce(() => new Promise(resolve => { finishRegular = resolve; }))
      .mockResolvedValueOnce([urgent] as never[]);
    Object.assign(f.notificationRepository.manager, { query: jest.fn().mockResolvedValue([{}]) });
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'synthetic-device' });
    const delivery = jest.spyOn(f.service as any, 'deliverSavedNotification').mockResolvedValue(true);
    const run = f.service.dispatchTransactionalNotifications();
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect(delivery).toHaveBeenCalledWith(urgent, true);
      expect(f.notificationRepository.query).toHaveBeenCalledWith(
        expect.stringContaining("notification.data ->> 'type' = ANY($1::text[])"),
        expect.arrayContaining([['new_booking', 'driver_dispatch_offer', 'trip_request_nearby', 'booking_response', 'trip_request_accepted', 'driver_offer', 'offer_accepted', 'safety_admin_alert']]));
      expect(f.notificationRepository.query).toHaveBeenCalledWith(
        expect.stringContaining("NOT (COALESCE(notification.data ->> 'type', '') = ANY($1::text[]))"), expect.any(Array));
      expect(f.queryBuilder.take).toHaveBeenCalledWith(5);
    } finally {
      finishRegular([]);
      await run;
    }
  });

  it('suppresses a booking invitation already accepted/cancelled or no longer owned by the recipient', async () => {
    const f = buildService();
    f.queryBuilder.getMany.mockResolvedValueOnce([{ id: 'stale', eventKey: 'booking:b:new',
      userId: 'driver', data: { type: 'new_booking', bookingId: 'b' } }] as never[]);
    const query = jest.fn().mockResolvedValue([]);
    Object.assign(f.notificationRepository.manager, { query });
    const delivery = jest.spyOn(f.service as any, 'sendFirebaseNotification').mockResolvedValue('synthetic');
    await f.service.dispatchUrgentNotifications();
    expect(query).toHaveBeenCalledWith(expect.stringContaining("b.status = 'pending'"), ['b', 'driver']);
    expect(delivery).not.toHaveBeenCalled();
    expectClaimedResult(f.notificationRepository, 'stale', { isActive: false, status: NotificationStatus.FAILED });
  });

  it('never delivers a saved device snapshot after its account has unregistered push', async () => {
    const f = buildService(); f.userRepository.findOne.mockResolvedValue({ fcmToken: null });
    const fetchSpy = jest.spyOn(global, 'fetch');
    const result = await (f.service as any).deliverSavedNotification({ id: 'saved', userId: 'a', fcmToken: 'ExpoPushToken[stale]' });
    expect(result).toBe(false); expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('revalidates ownership for account-addressed batches and supports current Expo tokens', async () => {
    const f = buildService();
    f.userRepository.findOne.mockImplementation(async ({ where }) => ({ fcmToken: where.id === 'a' ? null : 'ExpoPushToken[current]' }));
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true,
      json: async () => ({ data: { status: 'ok', id: 'ticket' } }) } as Response);
    await f.service.sendToMultiple(['stale-a', 'stale-b'], 'Trip', 'Message', {}, ['a', 'b']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchSpy.mock.calls[0][1]!.body as string).to).toBe('ExpoPushToken[current]');
  });

  it('routes an Expo token through Expo Push and persists the ticket', async () => {
    const { service, notificationRepository, userRepository } = buildService();
    userRepository.findOne.mockResolvedValue({
      id: 'driver-1',
      fcmToken: 'ExponentPushToken[expo-driver-token]',
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        data: { status: 'ok', id: 'expo-ticket-1' },
      }),
    } as unknown as Response);

    await expect(
      service.sendNotificationToUser(
        'driver-1',
        'Votre gain du trajet',
        '9 500 CDF disponibles',
        { type: 'driver_trip_revenue', amount: 9500 },
      ),
    ).resolves.toBe(true);

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://exp.host/--/api/v2/push/send',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(notificationRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: NotificationStatus.SENT,
        messageId: 'expo-ticket:expo-ticket-1',
      }),
    );
  });

  it('keeps a financial notification for retry when no token is registered', async () => {
    const { service, notificationRepository, userRepository } = buildService();
    userRepository.findOne.mockResolvedValue({
      id: 'driver-1',
      fcmToken: null,
    });
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      service.sendNotificationToUser(
        'driver-1',
        'Votre gain du trajet',
        '5 000 CDF a encaisser',
        { type: 'driver_trip_revenue' },
      ),
    ).resolves.toBe(false);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(notificationRepository.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: NotificationStatus.FAILED,
        errorMessage: 'Aucun token push actif pour cet utilisateur',
      }),
    );
  });

  it('clears an Expo token rejected as DeviceNotRegistered', async () => {
    const { service, userRepository } = buildService();
    const token = 'ExpoPushToken[expired-driver-token]';
    userRepository.findOne.mockResolvedValue({
      id: 'driver-1',
      fcmToken: token,
    });
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        data: {
          status: 'error',
          message: 'Device is not registered',
          details: { error: 'DeviceNotRegistered' },
        },
      }),
    } as unknown as Response);

    await expect(
      service.sendNotificationToUser(
        'driver-1',
        'Votre gain du trajet',
        'Gain disponible',
        { type: 'driver_trip_revenue' },
      ),
    ).resolves.toBe(false);

    expect(userRepository.update).toHaveBeenCalledWith(
      { id: 'driver-1', fcmToken: token },
      { fcmToken: null },
    );
  });

  it('claims critical notifications with FOR UPDATE SKIP LOCKED', async () => {
    const { service, queryBuilder, transactionalRepository } = buildService();
    const failedNotification = {
      id: 'notification-failed',
      status: NotificationStatus.FAILED,
      errorMessage: 'temporary error',
    };
    queryBuilder.getMany.mockResolvedValue([failedNotification]);

    const claimed = await (
      service as unknown as {
        claimCriticalFinancialNotifications: () => Promise<unknown[]>;
      }
    ).claimCriticalFinancialNotifications();

    expect(queryBuilder.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(queryBuilder.setOnLocked).toHaveBeenCalledWith('skip_locked');
    expect(queryBuilder.andWhere).toHaveBeenCalledWith(
      "(notification.eventKey IS NOT NULL OR notification.data ->> 'type' IN (:...types))",
      {
        types: expect.arrayContaining(['trip_request_driver_overdue']),
      },
    );
    expect(transactionalRepository.save).toHaveBeenCalledWith([
      expect.objectContaining({
        status: NotificationStatus.PENDING,
        errorMessage: expect.stringMatching(/^CRITICAL_PUSH_RETRY_CLAIMED:/),
      }),
    ]);
    expect(claimed).toHaveLength(1);
    const firstToken = failedNotification.errorMessage;
    await (service as any).claimCriticalFinancialNotifications();
    expect(failedNotification.errorMessage).not.toBe(firstToken);
  });

  it('critical retries use the bounded FCM transport and do not overlap on the same worker', async () => {
    const f = buildService();
    Object.assign(f.service, { firebaseApp: {} });
    const item = { id: 'retry-payment', userId: 'synthetic-user', title: 'Paiement reçu', body: 'Test',
      status: NotificationStatus.FAILED, data: { type: 'payment_received' } };
    f.queryBuilder.getMany.mockResolvedValue([item] as never[]);
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'synthetic-device' });
    let release!: (message: string) => void;
    const transport = jest.spyOn(boundedFirebase, 'sendBoundedFirebase')
      .mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const work = f.service.retryCriticalFinancialNotifications();
    await new Promise(resolve => setImmediate(resolve));
    expect(transport).toHaveBeenCalledTimes(1);
    await f.service.retryCriticalFinancialNotifications();
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(1);
    release('synthetic-message'); await work;
    expect(f.notificationRepository.save).not.toHaveBeenCalled();
    expect(f.notificationRepository.update).toHaveBeenCalledWith(expect.objectContaining({
      id: item.id, errorMessage: expect.stringMatching(/^CRITICAL_PUSH_RETRY_CLAIMED:/),
    }), expect.objectContaining({ status: NotificationStatus.SENT, messageId: 'synthetic-message' }));
    f.queryBuilder.getMany.mockResolvedValue([]);
    await f.service.retryCriticalFinancialNotifications();
    expect(f.queryBuilder.getMany).toHaveBeenCalledTimes(2);
  });

  it('delivers a committed outbox row only after the atomic claim returns', async () => {
    const { service, notificationRepository, userRepository, queryBuilder } =
      buildService();
    let claimed = false;
    const work = notificationRepository.query.getMockImplementation()!;
    notificationRepository.query.mockImplementation(
      async (sql, parameters) => {
        const result = await work(sql, parameters);
        claimed = true;
        return result;
      },
    );
    queryBuilder.getMany.mockResolvedValueOnce([
      {
        id: 'outbox',
        eventKey: 'wallet:entry',
        userId: 'user',
        status: NotificationStatus.PENDING,
        data: { type: 'wallet_admin_adjustment' },
        title: 'Solde ajusté',
        body: '+25 jetons',
      },
    ]);
    userRepository.findOne.mockResolvedValue({
      fcmToken: 'ExponentPushToken[new-device]',
    });
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => {
        expect(claimed).toBe(true);
        return {
          ok: true,
          json: async () => ({ data: { status: 'ok', id: 'ticket' } }),
        } as Response;
      });
    await service.dispatchTransactionalNotifications();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(notificationRepository.query).toHaveBeenCalledWith(
      expect.stringContaining('FOR UPDATE OF notification SKIP LOCKED'), expect.any(Array));
    expect(notificationRepository.manager.transaction).not.toHaveBeenCalled();
    expectClaimedResult(notificationRepository, 'outbox', {
      status: NotificationStatus.SENT,
      fcmToken: 'ExponentPushToken[new-device]',
      messageId: 'expo-ticket:ticket',
    });
  });

  it('keeps token-less outbox notifications then retries them using a newly registered device', async () => {
    const { service, notificationRepository, userRepository, queryBuilder } =
      buildService();
    const row = {
      id: 'outbox',
      eventKey: 'wallet:entry',
      userId: 'user',
      status: NotificationStatus.PENDING,
      data: { type: 'wallet_transfer_in' },
      title: 'Jetons reçus',
      body: '5 jetons',
    };
    queryBuilder.getMany.mockResolvedValueOnce([row]);
    userRepository.findOne.mockResolvedValue({ fcmToken: null });
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue({
        ok: true,
        json: async () => ({ data: { status: 'ok', id: 'ticket' } }),
      } as Response);
    await service.dispatchTransactionalNotifications();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(row.status).toBe(NotificationStatus.FAILED);
    userRepository.findOne.mockResolvedValue({
      fcmToken: 'ExpoPushToken[new-device]',
    });
    queryBuilder.getMany.mockResolvedValueOnce([row]);
    await service.retryCriticalFinancialNotifications();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(notificationRepository.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'outbox', errorMessage: expect.stringMatching(/^CRITICAL_PUSH_RETRY_CLAIMED:/) }),
      expect.objectContaining({ status: NotificationStatus.SENT }),
    );
  });

  it('does not send an outbox push when another worker has taken over its claim', async () => {
    const f = buildService();
    f.queryBuilder.getMany.mockResolvedValueOnce([{
      id: 'outbox', eventKey: 'wallet:entry', userId: 'user',
      status: NotificationStatus.PENDING, data: { type: 'wallet_transfer_in' },
    }]);
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'ExpoPushToken[device]' });
    f.notificationRepository.update.mockResolvedValue({ affected: 0 });
    const send = jest.spyOn(f.service as any, 'sendExpoPushNotification').mockResolvedValue('ticket');

    await f.service.dispatchTransactionalNotifications();

    expect(send).not.toHaveBeenCalled();
    expect(f.notificationRepository.save).not.toHaveBeenCalled();
    expect(f.notificationRepository.update).toHaveBeenCalledTimes(1);
    expect(f.notificationRepository.update).toHaveBeenCalledWith({
      id: 'outbox', status: NotificationStatus.PENDING,
      errorMessage: expect.stringMatching(/^TRANSACTIONAL_PUSH_CLAIMED:/),
    }, { updatedAt: expect.any(Function) });
  });

  it('suppresses obsolete pending withdrawal messages after the payout succeeds', async () => {
    const { service, notificationRepository, userRepository, queryBuilder } =
      buildService();
    Object.assign(notificationRepository.manager, {
      findOneBy: jest
        .fn()
        .mockResolvedValue({ userId: 'user', status: 'succeeded' }),
    });
    queryBuilder.getMany.mockResolvedValueOnce([
      {
        id: 'outbox',
        eventKey: 'wallet-withdrawal:payout:pending',
        userId: 'user',
        status: NotificationStatus.PENDING,
        data: { type: 'wallet_withdrawal_pending', withdrawalId: 'payout' },
      },
    ]);
    await service.dispatchTransactionalNotifications();
    expect(userRepository.findOne).not.toHaveBeenCalled();
    expectClaimedResult(notificationRepository, 'outbox', {
      isActive: false,
      status: NotificationStatus.FAILED,
    });
  });

  it('does not retry an approval that has since been revoked', async () => {
    const { service, notificationRepository, userRepository, queryBuilder } =
      buildService();
    Object.assign(notificationRepository.manager, {
      findOne: jest
        .fn()
        .mockResolvedValue({
          id: 'document',
          userId: 'user',
          status: 'rejected',
          reviewedBy: 'admin',
        }),
    });
    queryBuilder.getMany.mockResolvedValue([
      {
        id: 'outbox',
        eventKey: 'kyc:document:approved',
        userId: 'user',
        status: NotificationStatus.FAILED,
        data: { type: 'kyc_approved', kycId: 'document', status: 'approved' },
      },
    ]);
    await service.retryCriticalFinancialNotifications();
    expect(userRepository.findOne).not.toHaveBeenCalled();
    expect(notificationRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'outbox', errorMessage: expect.stringMatching(/^CRITICAL_PUSH_RETRY_CLAIMED:/) }),
      expect.objectContaining({ isActive: false }),
    );
  });

  it.each(['initial', 'retry'])('delivers a Didit approval without an admin reviewer (%s)', async (mode) => {
    const f = buildService();
    const reviewedAt = new Date('2026-10-07T10:00:00Z');
    Object.assign(f.notificationRepository.manager, {
      findOne: jest.fn().mockResolvedValue({
        id: 'document', userId: 'user', status: 'approved', reviewedBy: null, reviewedAt,
      }),
    });
    const row = {
      id: 'outbox', eventKey: `kyc:document:approved:${reviewedAt.toISOString()}`,
      userId: 'user', status: NotificationStatus.PENDING,
      data: { type: 'kyc_approved', kycId: 'document', status: 'approved', reviewedAt: reviewedAt.toISOString() },
      title: 'Identité vérifiée', body: 'Votre identité a été vérifiée avec succès.',
    };
    f.queryBuilder.getMany.mockResolvedValueOnce([row]);
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'ExpoPushToken[device]' });
    const send = jest.spyOn(f.service as any, 'sendExpoPushNotification').mockResolvedValue('ticket');
    if (mode === 'retry') await f.service.retryCriticalFinancialNotifications();
    else await f.service.dispatchTransactionalNotifications();
    expect(send).toHaveBeenCalledTimes(1);
    expect(row.status).toBe(NotificationStatus.SENT);
  });

  it.each([
    { id: 'newer-document' },
    { userId: 'another-user' },
    { reviewedAt: new Date('2026-10-07T11:00:00Z') },
  ])('suppresses an obsolete approval when the latest identity differs: %j', async (change) => {
    const f = buildService();
    const reviewedAt = new Date('2026-10-07T10:00:00Z');
    Object.assign(f.notificationRepository.manager, {
      findOne: jest.fn().mockResolvedValue({
        id: 'document', userId: 'user', status: 'approved', reviewedBy: null, reviewedAt, ...change,
      }),
    });
    f.queryBuilder.getMany.mockResolvedValueOnce([{
      id: 'outbox', eventKey: 'kyc:document:approved', userId: 'user', status: NotificationStatus.PENDING,
      data: { type: 'kyc_approved', kycId: 'document', status: 'approved', reviewedAt: reviewedAt.toISOString() },
    }]);
    await f.service.dispatchTransactionalNotifications();
    expect(f.userRepository.findOne).not.toHaveBeenCalled();
    expectClaimedResult(f.notificationRepository, 'outbox', { isActive: false, status: NotificationStatus.FAILED });
  });

  it.each([false, true])('keeps a Firebase timeout retryable without changing the event or ring deadline (expired=%s)', async expired => {
    const f = buildService();
    const ringUntil = new Date(Date.now() + 60_000).toISOString();
    const notification = { id: 'original-id', eventKey: 'response:original', userId: 'passenger',
      status: NotificationStatus.PENDING, isActive: true,
      data: { type: 'booking_response', bookingId: 'booking', ringUntil } };
    f.userRepository.findOne.mockResolvedValue({ fcmToken: 'synthetic-device' });
    const relevance = jest.spyOn(f.service as any, 'isCriticalNotificationStillDeliverable').mockResolvedValue(true);
    const send = jest.spyOn(f.service as any, 'sendFirebaseNotification')
      .mockRejectedValueOnce(new FirebaseDeliveryError('FCM_SEND_TIMEOUT', {
        code: 'messaging/send-timeout', phase: 'send', transient: true, timeoutMs: 15_000,
      })).mockResolvedValueOnce('local/receipt');
    const warn = jest.spyOn((f.service as any).logger, 'warn').mockImplementation(() => {});
    const error = jest.spyOn((f.service as any).logger, 'error').mockImplementation(() => {});
    f.queryBuilder.getMany.mockResolvedValueOnce([notification]);
    await f.service.dispatchUrgentNotifications();
    expectClaimedResult(f.notificationRepository, notification.id, {
      status: NotificationStatus.FAILED, errorMessage: 'FCM_SEND_TIMEOUT', isActive: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('reason=FCM_SEND_TIMEOUT phase=send transient=true timeoutMs=15000'));
    expect(error).not.toHaveBeenCalled();
    expect(f.userRepository.update).not.toHaveBeenCalled();
    expect((f.service as any).urgentWorkers).toBe(0);
    expect(notification.data.ringUntil).toBe(ringUntil);

    // Model a later outbox claim, not a second POST within the transport.
    relevance.mockResolvedValue(!expired);
    f.queryBuilder.getMany.mockResolvedValueOnce([notification]);
    await f.service.dispatchUrgentNotifications();
    expect(send).toHaveBeenCalledTimes(expired ? 1 : 2);
    expectClaimedResult(f.notificationRepository, notification.id, expired
      ? { status: NotificationStatus.FAILED, isActive: false }
      : { status: NotificationStatus.SENT, messageId: 'local/receipt' });
    expect(notification.id).toBe('original-id');
    expect(notification.data.ringUntil).toBe(ringUntil);
    expect((f.service as any).urgentWorkers).toBe(0);
  });

  it('isolates push failures between recipients and leaves the failed row retryable', async () => {
    const { service, userRepository, queryBuilder } = buildService();
    const failed = {
      id: 'a',
      eventKey: 'wallet:a',
      userId: 'a',
      status: NotificationStatus.PENDING,
      data: { type: 'wallet_transfer_out' },
    };
    const success = { ...failed, id: 'b', eventKey: 'wallet:b', userId: 'b' };
    queryBuilder.getMany.mockResolvedValueOnce([failed, success]);
    userRepository.findOne.mockResolvedValue({
      fcmToken: 'ExpoPushToken[device]',
    });
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(new Error('push unavailable'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { status: 'ok', id: 'ticket' } }),
      } as Response);
    await expect(
      service.dispatchTransactionalNotifications(),
    ).resolves.toBeUndefined();
    expect(failed.status).toBe(NotificationStatus.FAILED);
    expect(success.status).toBe(NotificationStatus.SENT);
  });

  it('does not retry an overdue pickup notification once the trip request expired', async () => {
    const {
      service,
      queryBuilder,
      notificationRepository,
      userRepository,
      tripRequestRepository,
    } = buildService();
    queryBuilder.getMany.mockResolvedValue([
      {
        id: 'notification-overdue',
        userId: 'passenger-1',
        fcmToken: '',
        data: {
          type: 'trip_request_driver_overdue',
          tripRequestId: 'request-expired',
        },
        status: NotificationStatus.FAILED,
        isActive: true,
        errorMessage: 'Aucun token push actif pour cet utilisateur',
      },
    ]);
    tripRequestRepository.findOne.mockResolvedValue({
      id: 'request-expired',
      passengerId: 'passenger-1',
      status: TripRequestStatus.EXPIRED,
      selectedDriverId: null,
      driverPickupOverdueNotifiedAt: null,
      departureDateMax: new Date(Date.now() - 60_000),
    });

    await service.retryCriticalFinancialNotifications();

    expect(userRepository.findOne).not.toHaveBeenCalled();
    expect(notificationRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'notification-overdue', errorMessage: expect.stringMatching(/^CRITICAL_PUSH_RETRY_CLAIMED:/) }),
      expect.objectContaining({
        status: NotificationStatus.FAILED,
        isActive: false,
        messageId: null,
        errorMessage:
          'Notification critique obsolete: demande de trajet non recuperable',
      }),
    );
  });

  it('checks Expo receipts and clears a token rejected by APNs or FCM', async () => {
    const { service, queryBuilder, notificationRepository, userRepository } =
      buildService();
    const token = 'ExpoPushToken[expired-after-ticket]';
    queryBuilder.getMany.mockResolvedValue([
      {
        id: 'notification-receipt',
        userId: 'driver-1',
        fcmToken: token,
        status: NotificationStatus.SENT,
        messageId: 'expo-ticket:receipt-1',
        errorMessage: null,
      },
    ]);
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: jest.fn().mockResolvedValue({
        data: {
          'receipt-1': {
            status: 'error',
            message: 'Device is no longer registered',
            details: { error: 'DeviceNotRegistered' },
          },
        },
      }),
    } as unknown as Response);

    await service.reconcileExpoPushReceipts();

    expect(userRepository.update).toHaveBeenCalledWith(
      { id: 'driver-1', fcmToken: token },
      { fcmToken: null },
    );
    expect(notificationRepository.update).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'notification-receipt', messageId: 'expo-ticket:receipt-1',
        status: NotificationStatus.SENT,
        errorMessage: expect.stringMatching(/^EXPO_RECEIPT_CHECKING:/),
      }),
      expect.objectContaining({
        status: NotificationStatus.FAILED,
        errorMessage: 'Device is no longer registered',
        pushPermanentFailure: true,
      }),
    );
  });
});

describe('NotificationService inbox scopes', () => {
  const buildService = () => {
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      getCount: jest.fn().mockResolvedValue(0),
    };
    const notificationRepository = {
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    };
    const service = new NotificationService(
      { get: jest.fn() } as any,
      notificationRepository as any,
      {} as any,
      {} as any,
    );

    return { service, queryBuilder };
  };

  const conditions = (queryBuilder: { andWhere: jest.Mock }) =>
    queryBuilder.andWhere.mock.calls.map((call) => String(call[0])).join(' | ');

  it('keeps delivery credentials and diagnostics out of every bounded page', async () => {
    const { service, queryBuilder } = buildService();
    queryBuilder.getManyAndCount.mockResolvedValue([[{
      id: 'item', title: 'title', data: { type: 'test' }, fcmToken: 'private',
      messageId: 'private', eventKey: 'private', errorMessage: 'private',
    }], 600]);
    const result = await service.findAllByUser('owner', { limit: 5000, offset: -1 });
    expect(queryBuilder.take).toHaveBeenCalledWith(100);
    expect(queryBuilder.skip).toHaveBeenCalledWith(0);
    expect(result.notifications[0]).toMatchObject({ id: 'item', title: 'title' });
    expect(JSON.stringify(result)).not.toContain('private');
    expect(result.total).toBe(600);
  });

  it('keeps every active notification when no scope is requested', async () => {
    const { service, queryBuilder } = buildService();

    await service.findAllByUser('admin-1');

    expect(queryBuilder.take).toHaveBeenCalledWith(50);
    expect(conditions(queryBuilder)).not.toContain('routineTypes');
  });

  it('hides routine trip and conversation notifications for the back-office', async () => {
    const { service, queryBuilder } = buildService();

    await service.findAllByUser('admin-1', { scope: 'critical', limit: 20 });

    const applied = conditions(queryBuilder);
    expect(applied).toContain('routineTypes');
    expect(applied).toContain("data ->> 'conversationId' IS NULL");

    const routineTypes = queryBuilder.andWhere.mock.calls
      .map((call) => call[1] as { routineTypes?: string[] } | undefined)
      .find((parameters) => parameters?.routineTypes)?.routineTypes;
    expect(routineTypes).toContain('trip_request');
    expect(routineTypes).toContain('pickup_confirmed');
    expect(routineTypes).not.toContain('driver_trip_revenue');
  });

  it('counts unread notifications within the same scope', async () => {
    const { service, queryBuilder } = buildService();
    queryBuilder.getCount.mockResolvedValue(3);

    const result = await service.findAllByUser('admin-1', {
      scope: 'critical',
    });

    expect(result.unreadCount).toBe(3);
    expect(conditions(queryBuilder)).toContain('notification.isRead = false');
  });
});
