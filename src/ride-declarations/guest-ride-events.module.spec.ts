import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BookingsService } from '../bookings/bookings.service';
import { TrackingGateway } from '../tracking/tracking.gateway';
import { DeclareRideStageService } from './commands/declare-ride-stage.service';
import { GuestRideEventsModule } from './guest-ride-events.module';
import { RideDeclarationsService } from './ride-declarations.service';

@Module({ imports: [GuestRideEventsModule], providers: [RideDeclarationsService] })
class DeclarationsFixture {}

@Module({ imports: [GuestRideEventsModule], providers: [TrackingGateway] })
class TrackingFixture {}

it('relays confirmed guest pickup across Nest consumers only to the assigned booking room', async () => {
  const result = { tripId: 'trip', isGuestRide: true, actor: 'driver', pickup: { status: 'confirmed' } };
  const module = await Test.createTestingModule({ imports: [DeclarationsFixture, TrackingFixture] })
    .useMocker(token => {
      if (token === DeclareRideStageService) return { execute: async () => result };
      if (token === BookingsService) return { invalidateManualRideCaches: async () => undefined };
      return {};
    }).compile();
  try {
    const emit = jest.fn();
    const to = jest.fn(() => ({ emit }));
    module.get(TrackingGateway).server = { to } as any;
    const declare = () => module.get(RideDeclarationsService).declare('booking', 'driver', {
      actorUserId: 'driver', eventId: 'event', stage: 'pickup', decision: 'confirm', occurredAt: new Date().toISOString(),
    });
    await declare();
    expect(to).toHaveBeenCalledWith('tracking-booking:trip:booking');
    expect(emit).toHaveBeenCalledWith('booking_auto_progress', {
      tripId: 'trip', events: [{ bookingId: 'booking', tripId: 'trip', type: 'pickup_confirmed' }],
    });
    result.isGuestRide = false;
    await declare();
    expect(to).toHaveBeenCalledTimes(1);
  } finally { await module.close(); }
});
