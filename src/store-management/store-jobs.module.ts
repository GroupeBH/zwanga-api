import { Module } from '@nestjs/common';
import { StoreConfig } from './store.config';
import { StoreAuth } from './store.auth';
import { StoreHttp } from './store.http';
import { StoreRepository } from './store.repository';
import { StoreWorker } from './store.worker';
import { GooglePlayProvider } from './google-play.provider';
import { AppleStoreProvider } from './apple-store.provider';
import { StoreAccess } from './store.permissions';
import { StoreReleaseAnnouncementsService } from './store-release-announcements.service';

/** No controllers or cron decorators: shared by the API and isolated BullMQ worker. */
@Module({
  providers: [
    StoreConfig,
    StoreAuth,
    StoreHttp,
    StoreRepository,
    StoreWorker,
    GooglePlayProvider,
    AppleStoreProvider,
    StoreAccess,
    StoreReleaseAnnouncementsService,
  ],
  exports: [StoreConfig, StoreRepository, StoreWorker, StoreAccess],
})
export class StoreJobsModule {}
