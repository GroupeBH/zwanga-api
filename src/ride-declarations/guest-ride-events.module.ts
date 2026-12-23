import { Module } from '@nestjs/common';
import { GuestRideEvents } from './guest-ride-events';

// Share one process-local transport between ride declarations and tracking.
@Module({
  providers: [GuestRideEvents],
  exports: [GuestRideEvents],
})
export class GuestRideEventsModule {}
