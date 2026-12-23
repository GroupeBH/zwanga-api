// Substitute only the application config loader: never read the developer .env.
jest.mock('../config/config.module', () => {
  const { Module } = require('@nestjs/common');
  const { ConfigModule } = require('@nestjs/config');
  const { validateRuntimeEnvironment } = require('../config/runtime.config');
  class IsolatedConfigModule {
    static forRoot() { return IsolatedConfigModule; }
  }
  Module({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [
          () => validateRuntimeEnvironment({
            NODE_ENV: 'test',
            DATABASE_HOST: '127.0.0.1',
            DATABASE_POOL_MAX: '90',
            TYPEORM_SYNCHRONIZE: 'true',
            AWS_REGION: 'eu-central-1',
            BULLMQ_ENABLED: 'true',
          }, 'worker'),
        ],
      }),
    ],
  })(IsolatedConfigModule);
  return { ConfigModule: IsolatedConfigModule };
});
import { Test } from '@nestjs/testing';
import { TransactionalNotificationsSubscriber } from '../notifications/transactional-notifications.subscriber';
import { ModulesContainer } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { TYPEORM_MODULE_OPTIONS } from '@nestjs/typeorm/dist/typeorm.constants';
import { WorkerModule } from './worker.module';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ProfileNameReviewService } from '../users/profile-name/profile-name-review.service';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { BackgroundJobHandlers } from './jobs.handlers';
import { OngoingTripExpiryService } from '../trips/ongoing-expiry/ongoing-trip-expiry.service';
import { AppUpdateJobsService } from '../app-updates/app-update-jobs.service';
import { StoreWorker } from '../store-management/store.worker';

it('boots only background services, with no controllers/cron or schema synchronization', async () => {
  const database = {
    subscribers: [] as unknown[],
    isInitialized: false,
    query: jest.fn(),
    transaction: jest.fn(),
  };
  const module = await Test.createTestingModule({ imports: [WorkerModule] })
    .overrideProvider(DataSource)
    .useValue(database)
    .compile();
  try {
    await module.init();
    expect(module.get(SmsDeliveryService)).toBeInstanceOf(SmsDeliveryService);
    expect(module.get(KycEvidenceService)).toBeInstanceOf(KycEvidenceService);
    expect(module.get(ProfileNameReviewService)).toBeInstanceOf(ProfileNameReviewService);
    expect(module.get(BackgroundJobHandlers)).toBeInstanceOf(BackgroundJobHandlers);
    const stores = module.get(StoreWorker);
    const schedule = jest.spyOn(stores, 'schedule').mockResolvedValue(undefined);
    const tick = jest.spyOn(stores, 'tick').mockResolvedValue(undefined);
    await module.get(BackgroundJobHandlers).handlers()['store-imports-v1']();
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(tick).toHaveBeenCalledWith('bullmq');
    expect(database.subscribers).toContain(module.get(TransactionalNotificationsSubscriber));
    expect(module.get(OngoingTripExpiryService)).toBeInstanceOf(OngoingTripExpiryService);
    expect(module.get(AppUpdateJobsService)).toBeInstanceOf(AppUpdateJobsService);
    expect(() => module.get(SchedulerRegistry)).toThrow();
    for (const entry of module.get(ModulesContainer).values()) {
      expect(entry.controllers.size).toBe(0);
      for (const provider of entry.providers.values()) {
        const prototype = provider.metatype?.prototype;
        if (!prototype) continue;
        for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(prototype))) {
          if (typeof descriptor.value === 'function')
            expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, descriptor.value)).toBeUndefined();
        }
      }
    }
    const options = module.get(TYPEORM_MODULE_OPTIONS);
    expect(options.synchronize).toBe(false);
    expect(options.migrationsRun).toBe(false);
    expect(options.extra.max).toBe(3);
    expect(database.query).not.toHaveBeenCalled();
    expect(database.transaction).not.toHaveBeenCalled();
  } finally {
    await module.close();
    expect(database.subscribers).toEqual([]);
  }
});
