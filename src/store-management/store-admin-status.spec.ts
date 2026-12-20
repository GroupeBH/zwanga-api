import { ConfigService } from '@nestjs/config';
import { StoreConfig } from './store.config';
import { StoreService } from './store.service';
import { StoreScheduler } from './store.scheduler';
import { storeImportAlerts } from './store-import-status';
import { readExecution } from './store-source-status';
import { UserRole } from '../users/entities/user.entity';

describe('Admin integration configuration status', () => {
  const status = (values: Record<string, string>) =>
    new StoreService(
      new StoreConfig(new ConfigService(values)),
      {} as any,
      {} as any,
    ).status(UserRole.SUPER_ADMIN);
  it('exposes only safe feature flags and authentication modes without credentials', () => {
    const result = status({
      STORE_MANAGEMENT_ENABLED: 'true',
      STORE_GOOGLE_AUTH_MODE: 'aws_wif',
      STORE_GOOGLE_CLIENT_EMAIL: 'private-email',
      STORE_GOOGLE_WIF_AUDIENCE: 'private-audience',
      STORE_APPLE_PRIVATE_KEY: 'private-p8',
      STORE_APPLE_KEY_ID: 'private-key-id',
      MOBILE_OPERATIONS_ENABLED: 'true',
      MOBILE_CAMPAIGNS_ENABLED: 'true',
    });
    expect(result.features).toEqual({
      mobileOperations: true,
      mobileCampaigns: true,
      reviewReplies: false,
      googleTemporaryEdits: false,
    });
    expect(
      result.platforms.find((p) => p.platform === 'google')?.authMode,
    ).toBe('aws_wif');
    expect(result.platforms.find((p) => p.platform === 'apple')?.authMode).toBe(
      'apple_team_key',
    );
    expect(JSON.stringify(result)).not.toContain('private-');
  });
  it('keeps dependent operations off while their module is disabled', () => {
    const result = status({
      MOBILE_CAMPAIGNS_ENABLED: 'true',
      STORE_REVIEW_REPLIES_ENABLED: 'true',
      STORE_GOOGLE_TEMPORARY_EDITS_ENABLED: 'true',
    });
    expect(Object.values(result.features).every((v) => v === false)).toBe(true);
  });
  it('never reflects unknown environment values to the browser', () => {
    expect(
      status({ STORE_GOOGLE_AUTH_MODE: 'secret-misconfigured-value' })
        .platforms[0].authMode,
    ).toBe('invalid');
  });
  it.each([
    ['false', 'false', 'api_cron'],
    ['false', 'true', 'bullmq'],
    ['true', 'false', 'bullmq'],
    ['true', 'true', 'bullmq'],
  ])('keeps the scheduler and status consistent for global=%s stores=%s', async (global, stores, executor) => {
    const flags = { BULLMQ_ENABLED: global, STORE_IMPORTS_BULLMQ_ENABLED: stores };
    const worker = { schedule: jest.fn(), tick: jest.fn() };
    await new StoreScheduler(new ConfigService(flags), worker as any).tick();
    expect(status(flags).executor).toBe(executor);
    expect(worker.schedule).toHaveBeenCalledTimes(executor === 'bullmq' ? 0 : 1);
    expect(worker.tick).toHaveBeenCalledTimes(executor === 'bullmq' ? 0 : 1);
    if (executor === 'api_cron') expect(worker.tick).toHaveBeenCalledWith('api_cron');
  });
  it('only marks an import as stale after 36 hours and avoids duplicate failure alerts', () => {
    const job = { id: 'a', task: 'reports', platform: 'apple', state: 'succeeded', completedAt: new Date(0), errorCode: null } as const;
    const cutoff = 36 * 3600000;
    expect(storeImportAlerts([job], ['apple'], cutoff)).toEqual([]);
    expect(storeImportAlerts([job], ['apple'], cutoff + 1)).toHaveLength(1);
    expect(storeImportAlerts([{ ...job, state: 'unavailable' }], ['apple'], cutoff + 1))
      .toEqual([expect.objectContaining({ severity: 'warning' })]);
  });
  it('never publishes raw source responses or other audit details', () => {
    expect(readExecution({ executor: 'api_cron', private: 'secret', issues: [
      { source: 'https://example.invalid/secret', code: 'raw message' },
    ] })).toEqual({ executor: 'api_cron', issues: [
      { source: 'unknown', code: 'SYNC_PROCESSING_FAILED' },
    ] });
  });
});
