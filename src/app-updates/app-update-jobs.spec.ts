import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { AppUpdateJobsService } from './app-update-jobs.service';
import { AppUpdateScheduler } from './app-update.scheduler';
import { AppUpdateDispatchService } from './app-update-dispatch.service';
import { InstallationUpdateDispatchService } from './installation-update-dispatch.service';
import { AppUpdateJobsModule } from './app-update-jobs.module';
import { AppUpdatesModule } from './app-updates.module';

describe('app update background preparation', () => {
  const fixture = () => {
    const users = {
      enqueueUpdates: jest
        .fn()
        .mockResolvedValue({ state: 'prepared', queued: 1 }),
    };
    const installs = {
      enqueue: jest.fn().mockResolvedValue({ state: 'prepared', queued: 2 }),
    };
    return {
      users,
      installs,
      jobs: new AppUpdateJobsService(users as any, installs as any),
    };
  };
  it('runs both bounded audiences sequentially, with no release or recipient payload', async () => {
    const f = fixture();
    f.installs.enqueue.mockImplementation(async () => {
      expect(f.users.enqueueUpdates).toHaveBeenCalledTimes(1);
      return { state: 'prepared', queued: 1 };
    });
    await f.jobs.tick();
    expect(f.users.enqueueUpdates).toHaveBeenCalledWith();
    expect(f.installs.enqueue).toHaveBeenCalledWith();
  });
  it.each(['retry_pending', 'throw'])(
    'reports %s without starving the second audience',
    async (failure) => {
      const f = fixture();
      if (failure === 'throw')
        f.users.enqueueUpdates.mockRejectedValue(
          new Error('private SQL detail'),
        );
      else
        f.users.enqueueUpdates.mockResolvedValue({ state: failure, queued: 0 });
      await expect(f.jobs.tick()).rejects.toThrow(
        'APP_UPDATE_PREPARATION_PENDING',
      );
      expect(f.installs.enqueue).toHaveBeenCalledTimes(1);
      f.users.enqueueUpdates.mockResolvedValue({
        state: 'prepared',
        queued: 0,
      });
      await expect(f.jobs.tick()).resolves.toBeUndefined();
    },
  );
  it('reports the installation failure too', async () => {
    const f = fixture();
    f.installs.enqueue.mockResolvedValue({ state: 'retry_pending', queued: 1 });
    await expect(f.jobs.tick()).rejects.toThrow(
      'APP_UPDATE_PREPARATION_PENDING',
    );
  });
  it('does not query or send anything when the feature is disabled', async () => {
    const db = { query: jest.fn() },
      config = new ConfigService({ APP_UPDATES_ENABLED: 'false' });
    const jobs = new AppUpdateJobsService(
      new AppUpdateDispatchService(db as any, config),
      new InstallationUpdateDispatchService(db as any, config),
    );
    await jobs.tick();
    expect(db.query).not.toHaveBeenCalled();
  });
  it.each([
    ['true', 0],
    ['false', 1],
    [undefined, 1],
  ])(
    'uses the API fallback only when BULLMQ_ENABLED=%s permits it',
    async (enabled, calls) => {
      const jobs = { tick: jest.fn() };
      await new AppUpdateScheduler(
        new ConfigService({ BULLMQ_ENABLED: enabled }),
        jobs as any,
      ).scheduledTick();
      expect(jobs.tick).toHaveBeenCalledTimes(calls as number);
    },
  );
  it('has one API scheduler and no decorators or duplicate dispatch providers in the worker module', () => {
    expect(
      Reflect.getMetadata(
        SCHEDULE_CRON_OPTIONS,
        AppUpdateScheduler.prototype.scheduledTick,
      ),
    ).toMatchObject({ cronTime: '*/30 * * * * *', waitForCompletion: true });
    for (const method of [
      AppUpdateDispatchService.prototype.enqueueUpdates,
      InstallationUpdateDispatchService.prototype.enqueue,
      AppUpdateJobsService.prototype.tick,
    ])
      expect(
        Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, method),
      ).toBeUndefined();
    expect(
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppUpdatesModule),
    ).toContain(AppUpdateJobsModule);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppUpdatesModule),
    ).toContain(AppUpdateScheduler);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppUpdatesModule),
    ).not.toContain(AppUpdateDispatchService);
    expect(
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppUpdatesModule),
    ).not.toContain(InstallationUpdateDispatchService);
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppUpdateJobsModule) ??
        [],
    ).toEqual([]);
  });
});
