import { ExecutionContext } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import { createClient } from 'redis';
import { of } from 'rxjs';
import type { RedisService } from '../common/services/redis.service';
import { claimUnboundDepositCheck } from '../payments/flexpay-callback-limit';
import { ExportConcurrencyInterceptor } from './export-concurrency.interceptor';

// Run only inside test/run-otp-redis.cjs, on its disposable loopback server.
const port = Number(process.env.OTP_TEST_REDIS_PORT);
const password = process.env.OTP_TEST_REDIS_PASSWORD;
(port && password ? describe : describe.skip)(
  'shared limits across API replicas',
  () => {
    const options = {
      socket: { host: '127.0.0.1', port, reconnectStrategy: false as const },
      password,
    };
    const clients = [createClient(options), createClient(options)];
    const replicas = clients.map(
      (client) => ({ getClient: () => client }) as unknown as RedisService,
    );
    const guards = replicas.map(
      (redis) => new ExportConcurrencyInterceptor(redis),
    );
    const keys = ['admin:exports:v1:0', 'admin:exports:v1:1'];
    beforeAll(async () => {
      await Promise.all(clients.map((client) => client.connect()));
    });
    afterAll(async () => {
      await Promise.all(clients.map((client) => client.quit()));
    });

    function download(replica: number, response: EventEmitter) {
      const context = {
        switchToHttp: () => ({ getResponse: () => response }),
      } as unknown as ExecutionContext;
      return guards[replica].intercept(context, {
        handle: () => of('spreadsheet'),
      });
    }

    it('holds two slots until finish or close and ignores an expired holder closing late', async () => {
      const a = new EventEmitter(),
        b = new EventEmitter(),
        c = new EventEmitter();
      await download(0, a);
      await download(1, b);
      await expect(download(1, c)).rejects.toMatchObject({
        status: 503,
        response: { code: 'EXPORT_BUSY' },
      });
      const [first, second] = await clients[0].mGet(keys);
      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(first).not.toBe(second);
      expect(await clients[0].pTTL(keys[0])).toBeGreaterThan(0);
      await clients[0].pExpire(keys[0], 0);
      await download(1, c);
      a.emit('close');
      const replacement = await clients[0].get(keys[0]);
      expect(replacement).toBeTruthy();
      expect(replacement).not.toBe(first);
      c.emit('finish');
      b.emit('close');
      await clients[1].ping();
      expect(await clients[0].mGet(keys)).toEqual([null, null]);
    });

    it('allows one provider check per payment across replicas and allows retry after expiry', async () => {
      const id = 'synthetic-payment';
      const results = await Promise.allSettled(
        replicas.map((redis) => claimUnboundDepositCheck(redis, id)),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.find((result) => result.status === 'rejected'),
      ).toMatchObject({ reason: { status: 429 } });
      await claimUnboundDepositCheck(replicas[0], 'other-payment');
      const key = 'payments:flexpay:unbound-check:v1:' + id;
      const ttl = await clients[0].pTTL(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(5000);
      await clients[0].pExpire(key, 0);
      await claimUnboundDepositCheck(replicas[1], id);
    });
  },
);
