import { RequestMapGateway } from './request-map.gateway';
import { RequestDriverQueue } from './dispatch/request-driver-queue';
import { DriverAvailabilityWakeups } from './dispatch/driver-availability-wakeups';
import { DriverAvailabilityChanges } from './dispatch/driver-availability-changes';
import { SequentialDispatchService } from './dispatch/sequential-dispatch.service';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { TripRequestsService } from './trip-requests.service';
import { RideRescuesController } from './ride-rescues.controller';
import { TripRequestsController } from './trip-requests.controller';
import { TripRequest } from './entities/trip-request.entity';
import { DriverOffer } from './entities/driver-offer.entity';
import { User } from '../users/entities/user.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { CommonModule } from '../common/common.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { TripsModule } from '../trips/trips.module';
import { BookingsModule } from '../bookings/bookings.module';
import { GoogleMapsModule } from '../google-maps/google-maps.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { WeatherModule } from '../weather/weather.module';
import { TripRequestRecoveryModule } from './trip-request-recovery.module';
import { DriverDispatchService } from './dispatch/dispatch.service';
import { SharedTripOffersController } from './shared-trip-offers.controller';
import { SharedTripOffersService } from './shared-trip-offers.service';
import { DriverDispatchController } from './dispatch/dispatch.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([TripRequest, DriverOffer, User, Vehicle]),
    ScheduleModule,
    CommonModule,
    NotificationsModule,
    TripsModule,
    BookingsModule,
    GoogleMapsModule,
    SubscriptionsModule,
    WeatherModule,
    TripRequestRecoveryModule,
  ],
  controllers: [RideRescuesController, DriverDispatchController, TripRequestsController, SharedTripOffersController],
  providers: [RequestMapGateway, RequestDriverQueue, DriverAvailabilityWakeups, DriverAvailabilityChanges, SequentialDispatchService, TripRequestsService, DriverDispatchService, SharedTripOffersService],
  exports: [TripRequestsService],
})
export class TripRequestsModule {}
