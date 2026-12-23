import { createClient } from 'redis';
import { RedisService } from '../common/services/redis.service';
import { PaymentProvider } from './entities/payment-transaction.entity';
import { PaymentFailover } from './payment-failover';
import { flexPaySubmissionError } from './flexpay-availability';

// The shared-limits runner provisions a fresh password-protected loopback Redis.
const port = Number(process.env.OTP_TEST_REDIS_PORT);
const password = process.env.OTP_TEST_REDIS_PASSWORD;
(port && password ? describe : describe.skip)(
  'Payment failover across API replicas',
  () => {
    const clients = [0, 1].map(() =>
      createClient({
        socket: { host: '127.0.0.1', port, reconnectStrategy: false },
        password,
      }),
    );
    beforeAll(async () => {
      await Promise.all(clients.map((client) => client.connect()));
    });
    afterAll(async () => {
      await Promise.all(
        clients
          .filter((client) => client.isOpen)
          .map((client) => client.quit()),
      );
    });

    it('shares a 60 second cooldown without authorizing a replay or affecting payouts', async () => {
      const [primary, replica] = clients.map((client) => {
        const service = new RedisService({} as never);
        Object.assign(service, { client });
        return new PaymentFailover(service);
      });
      const providers = [PaymentProvider.FLEXPAY, PaymentProvider.PAWAPAY];
      const error = flexPaySubmissionError(
        { isAxiosError: true, code: 'ECONNRESET' },
        'reset',
      );
      expect(await primary.maySwitch('deposits', providers[0], error)).toBe(
        false,
      );
      expect(await replica.order('deposits', providers)).toEqual([
        providers[1],
        providers[0],
      ]);
      expect(await replica.order('payouts', providers)).toEqual(providers);
      const key = 'payments:failover:flexpay:deposits';
      const ttl = await clients[1].pTTL(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60000);
      await clients[1].pExpire(key, 0);
      expect(await replica.order('deposits', providers)).toEqual(providers);
    });
  },
);
