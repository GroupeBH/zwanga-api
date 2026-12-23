import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Booking } from '../bookings/entities/booking.entity';
import { Trip } from '../trips/entities/trip.entity';
import { TrackingGateway } from './tracking.gateway';
import { TripsModule } from '../trips/trips.module';
import { BookingsModule } from '../bookings/bookings.module';
import { GuestRideEventsModule } from '../ride-declarations/guest-ride-events.module';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import { TripShareLink } from './entities/trip-share-link.entity';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';
import { TrackingShutdownService } from './tracking-shutdown.service';
import { RideProgressWorker } from './ride-progress.worker';
import { TrackingStateService } from './tracking-state.service';

@Module({
  imports: [
    TripsModule,
    BookingsModule,
    GuestRideEventsModule,
    JwtModule,
    ConfigModule,
    TypeOrmModule.forFeature([TripShareLink, Trip, Booking]),
  ],
  controllers: [TrackingController],
  providers: [TrackingGateway, TrackingService, TrackingStateService, TrackingShutdownService, RideProgressWorker],
})
export class TrackingModule {}

