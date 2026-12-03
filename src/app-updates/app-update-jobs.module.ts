import { Module } from '@nestjs/common';
import { AppUpdateDispatchService } from './app-update-dispatch.service';
import { InstallationUpdateDispatchService } from './installation-update-dispatch.service';
import { AppUpdateJobsService } from './app-update-jobs.service';

/** No controllers, scheduler, push transport or AppModule in the worker. */
@Module({
  providers: [
    AppUpdateDispatchService,
    InstallationUpdateDispatchService,
    AppUpdateJobsService,
  ],
  exports: [
    AppUpdateDispatchService,
    InstallationUpdateDispatchService,
    AppUpdateJobsService,
  ],
})
export class AppUpdateJobsModule {}
