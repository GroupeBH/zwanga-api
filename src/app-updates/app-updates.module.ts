import { Module } from '@nestjs/common';
import { AppUpdatesController } from './app-updates.controller';
import { AppUpdatesService } from './app-updates.service';
import { InstallationUpdatesController } from './installation-updates.controller';
import { InstallationUpdatesService } from './installation-updates.service';
import { AppUpdateDeliveryService } from './app-update-delivery.service';
import { AppUpdateJobsModule } from './app-update-jobs.module';
import { AppUpdateScheduler } from './app-update.scheduler';

@Module({ imports: [AppUpdateJobsModule], controllers: [AppUpdatesController, InstallationUpdatesController], providers: [AppUpdatesService, InstallationUpdatesService, AppUpdateDeliveryService, AppUpdateScheduler], exports: [InstallationUpdatesService, AppUpdatesService] })
export class AppUpdatesModule {}
