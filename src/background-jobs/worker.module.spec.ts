// Substitute only the application config loader: never read the developer .env.
jest.mock('../config/config.module', () => {
  const { Module } = require('@nestjs/common');
  const { ConfigModule } = require('@nestjs/config');
  class IsolatedConfigModule {}
  Module({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [
          () => ({
            NODE_ENV: 'test',
            DATABASE_HOST: '127.0.0.1',
            DATABASE_POOL_MAX: '90',
            TYPEORM_SYNCHRONIZE: 'true',
            AWS_REGION: 'eu-central-1',
          }),
        ],
      }),
    ],
  })(IsolatedConfigModule);
  return { ConfigModule: IsolatedConfigModule };
});
import { Test } from '@nestjs/testing';
import { ModulesContainer } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { TYPEORM_MODULE_OPTIONS } from '@nestjs/typeorm/dist/typeorm.constants';
import { WorkerModule } from './worker.module';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ProfileNameReviewService } from '../users/profile-name/profile-name-review.service';

it('boots only background services, with no controllers/cron or schema synchronization', async () => {
  const database = {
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
    expect(() => module.get(SchedulerRegistry)).toThrow();
    for (const entry of module.get(ModulesContainer).values())
      expect(entry.controllers.size).toBe(0);
    const options = module.get(TYPEORM_MODULE_OPTIONS);
    expect(options.synchronize).toBe(false);
    expect(options.migrationsRun).toBe(false);
    expect(options.extra.max).toBe(3);
    expect(database.query).not.toHaveBeenCalled();
    expect(database.transaction).not.toHaveBeenCalled();
  } finally {
    await module.close();
  }
});
