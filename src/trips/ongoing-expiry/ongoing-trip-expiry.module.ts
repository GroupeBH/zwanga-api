import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { CacheModule } from '@nestjs/cache-manager';
import { ConfigModule } from '@nestjs/config';
import { CacheService } from '../../common/services/cache.service';
import { GoogleMapsService } from '../../google-maps/google-maps.service';
import { OngoingTripExpiryService } from './ongoing-trip-expiry.service';
import { OngoingTripExpiryRepository } from './ongoing-trip-expiry.repository';
import { TypeOrmOngoingTripExpiryRepository } from './typeorm-ongoing-trip-expiry.repository';

/** Service-only composition: no API controllers, payment services or cron in workers.
 * This small in-memory route cache is private to this module, not the API Redis cache. */
@Module({
  imports: [
    ConfigModule,
    HttpModule.register({ timeout: 5000, maxRedirects: 0 }),
    CacheModule.register({ max: 100, ttl: 60_000 }),
  ],
  providers: [
    CacheService,
    GoogleMapsService,
    OngoingTripExpiryService,
    {
      provide: OngoingTripExpiryRepository,
      useClass: TypeOrmOngoingTripExpiryRepository,
    },
  ],
  exports: [OngoingTripExpiryService],
})
export class OngoingTripExpiryModule {}
