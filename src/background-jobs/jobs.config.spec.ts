import { ConfigService } from '@nestjs/config';
import {
  BackgroundJobsConfig,
  bullJobsEnabled,
  jobsSettings,
} from './jobs.config';
import { assertNoEviction, deadline } from './jobs.runtime';
import { jobMetrics } from './jobs.metrics';
import { JobFailure } from './job-failure';
import { SmsDeliveryScheduler } from '../sms-marketing/sms-delivery.scheduler';
import { KycEvidenceScheduler } from '../users/kyc-evidence/kyc-evidence.scheduler';
import { ProfileNameReviewScheduler } from '../users/profile-name/profile-name-review.scheduler';

describe('background jobs configuration and cron cutover', () => {
  it('reports a known failure category without exposing the original exception or job data', () => {
    const error = new JobFailure(Object.assign(new Error('private'), { code: '40P01' }));
    expect(error.message).toBe('BACKGROUND_JOB_FAILED');
    const event = jobMetrics({ event: 'job-failed', category: error.category });
    expect(event.category).toBe('deadlock');
    expect(event.Errors).toBe(1);
    expect(JSON.stringify([error, event])).not.toContain('private');
    expect(new JobFailure(Object.assign(new Error('private'), { name: 'private' })).category).toBe('unknown');
    expect(jobMetrics({ event: 'job-failed', category: 'private' } as any)).not.toHaveProperty('category');
  });
  it('isolates alarm dimensions by environment without serializing unexpected payloads', () => {
    const metric = jobMetrics(
      { event: 'heartbeat', extra: 'synthetic-private-data' } as any,
      'production',
    );
    expect(metric.Environment).toBe('production');
    expect(metric._aws.CloudWatchMetrics[0].Dimensions[0]).toContain(
      'Environment',
    );
    expect(JSON.stringify(metric)).not.toContain('synthetic-private-data');
    expect(() =>
      jobMetrics({ event: 'heartbeat' }, 'invalid/environment'),
    ).toThrow();
  });
  const config = (overrides: Record<string, string> = {}) =>
    new ConfigService({
      NODE_ENV: 'production',
      REDIS_URL: 'rediss://:cache-secret@cache.test:6379/0',
      BULLMQ_REDIS_URL: 'rediss://:job-secret@jobs.test:6379/0',
      BULLMQ_ENABLED: 'false',
      ...overrides,
    });
  it('defaults disabled and never connects during API config validation', () => {
    expect(bullJobsEnabled(config())).toBe(false);
    expect(() =>
      new BackgroundJobsConfig(config({ BULLMQ_REDIS_URL: '' })).onModuleInit(),
    ).not.toThrow();
    expect(() =>
      new BackgroundJobsConfig(
        config({ BULLMQ_ENABLED: 'true' }),
      ).onModuleInit(),
    ).not.toThrow();
  });
  it.each(['1', 'yes', 'TRUE'])('rejects ambiguous flags %s', (flag) => {
    expect(() => bullJobsEnabled(config({ BULLMQ_ENABLED: flag }))).toThrow(
      'BULLMQ_ENABLED_INVALID',
    );
  });
  it.each([
    '',
    'redis://:password@jobs.test:6379/0',
    'rediss://jobs.test:6379',
    'rediss://:password@cache.test:6379/9',
    'rediss://:password@jobs.test:6379/0?tls=false',
    'rediss://:password@jobs.test:6379/nope',
    'http://jobs.test/',
  ])('rejects unsafe queue URL', (url) => {
    expect(() => jobsSettings(config({ BULLMQ_REDIS_URL: url }))).toThrow(
      'BULLMQ_CONFIGURATION_INVALID',
    );
  });
  it('rejects same local server even with a different DB and hostname spelling', () => {
    expect(() =>
      jobsSettings(
        config({
          NODE_ENV: 'test',
          REDIS_URL: 'redis://localhost:6379/0',
          BULLMQ_REDIS_URL: 'redis://127.0.0.1:6379/15',
        }),
      ),
    ).toThrow();
  });
  it('uses TLS verification and Bull prefix, not ioredis keyPrefix', () => {
    const result = jobsSettings(config({ BULLMQ_PREFIX: 'test-jobs' }));
    expect(result.prefix).toBe('test-jobs');
    expect(result.connection.tls).toEqual({ rejectUnauthorized: true });
    expect(result.connection.keyPrefix).toBeUndefined();
    expect(() =>
      jobsSettings(config({ BULLMQ_PREFIX: 'invalid:prefix' })),
    ).toThrow();
  });
  it('refuses eviction-capable Redis and bounds control commands', async () => {
    expect(() =>
      assertNoEviction('maxmemory_policy:allkeys-lru\r\n'),
    ).toThrow();
    expect(() =>
      assertNoEviction('maxmemory_policy:noeviction\r\n'),
    ).not.toThrow();
    await expect(deadline(new Promise(() => {}), 10)).rejects.toThrow(
      'BULLMQ_DEADLINE',
    );
  });
  it.each(['true', 'false'])(
    'selects exactly the intended legacy cron owner: %s',
    async (flag) => {
      const sms = {
        config: { env: config({ BULLMQ_ENABLED: flag }) },
        tick: jest.fn(async () => {}),
      };
      const kyc = {
        config: config({ BULLMQ_ENABLED: flag }),
        tick: jest.fn(async () => {}),
      };
      const profile = { tick: jest.fn(async () => {}) };
      await new SmsDeliveryScheduler(sms.config as any, sms as any).scheduledTick();
      await new KycEvidenceScheduler(kyc.config as any, kyc as any).scheduledTick();
      await new ProfileNameReviewScheduler(kyc.config as any, profile as any).scheduledTick();
      expect(sms.tick).toHaveBeenCalledTimes(flag === 'true' ? 0 : 1);
      expect(kyc.tick).toHaveBeenCalledTimes(flag === 'true' ? 0 : 1);
      expect(profile.tick).toHaveBeenCalledTimes(flag === 'true' ? 0 : 1);
    },
  );
});
