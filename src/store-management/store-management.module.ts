import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { STORE_ENTITIES } from './store.entities';
import { StoreService } from './store.service';
import { StoreController } from './store.controller';
import { StorePermissionsGuard } from './store.permissions';
import { StoreOperationsController } from './store-operations.controller';
import { StoreOperationsService } from './store-operations.service';
import { StoreAlertsService } from './store-alerts.service';
import { StoreExportsService } from './store-exports.service';
import { StoreJobsModule } from './store-jobs.module';
import { StoreScheduler } from './store.scheduler';

@Module({
  imports: [TypeOrmModule.forFeature(STORE_ENTITIES), StoreJobsModule],
  controllers: [StoreController, StoreOperationsController],
  exports: [StoreJobsModule, StorePermissionsGuard, StoreService, StoreAlertsService, StoreOperationsService],
  providers: [
    StoreScheduler,
    StoreService,
    StorePermissionsGuard,
    StoreOperationsService,
    StoreAlertsService,
    StoreExportsService,
  ],
})
export class StoreManagementModule {}
