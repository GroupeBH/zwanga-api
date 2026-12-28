import { CACHE_MODULE_OPTIONS } from '@nestjs/cache-manager';
import { INestApplication } from '@nestjs/common';
import { ScheduleExplorer } from '@nestjs/schedule/dist/schedule.explorer';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { ApiExceptionFilter } from '../src/common/filters/api-exception.filter';
import { RedisService } from '../src/common/services/redis.service';

describe('HTTP routes and global guards (e2e)', () => {
  let app: INestApplication<App>;
  const increment = jest.fn().mockResolvedValue([1, 60000]);

  beforeAll(async () => {
    // Load the real module graph and guards. These requests must not need a live
    // database, a Redis instance, or any scheduled background work.
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DataSource)
      .useValue(new DataSource({ type: 'postgres' }))
      .overrideProvider(CACHE_MODULE_OPTIONS)
      .useValue({})
      .overrideProvider(RedisService)
      .useValue({ getClient: () => ({ eval: increment }) })
      .overrideProvider(ScheduleExplorer)
      .useValue({ onModuleInit() {} })
      .compile();

    app = moduleFixture.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1', { exclude: ['health', 'health/live'] });
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.listen(0, '127.0.0.1');
  }, 30000);

  afterAll(async () => {
    // TrackingShutdownService grants connected clients 10 seconds to reconnect.
    await app?.close();
  }, 20000);

  it('serves the public greeting under the API prefix with throttling', async () => {
    increment.mockClear();
    await request(app.getHttpServer())
      .get('/api/v1')
      .expect(200, 'Hello World!');
    expect(increment).toHaveBeenCalledTimes(1);
    await request(app.getHttpServer()).get('/').expect(404);
  });

  it('keeps liveness public and independent of Redis', async () => {
    increment.mockClear();
    const { body } = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(body).toMatchObject({ status: 'ok', uptime: expect.any(Number) });
    expect(increment).not.toHaveBeenCalled();
    await request(app.getHttpServer()).get('/api/v1/health/live').expect(404);
  });

  it('rejects anonymous profile access before any database lookup', async () => {
    await request(app.getHttpServer()).get('/api/v1/users/me').expect(401);
  });
});
