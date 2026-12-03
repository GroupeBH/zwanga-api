import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Booking } from '../../bookings/entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { RideDeclarationRepository } from '../repositories/ride-declaration.repository';
import { RideDeclarationReadsService } from './ride-declaration-reads.service';

function fixture() {
  const trip = {
    id: 'trip',
    driverId: 'driver',
    tripRequestId: 'request',
  } as Trip;
  const booking = {
    id: 'booking',
    tripId: trip.id,
    passengerId: 'passenger',
    trip,
    rideDeclarations: {
      pickup: { driver: { decision: 'confirm', eventId: 'private-evidence' } },
    },
    pickedUp: true,
    passenger: {
      email: 'synthetic@example.invalid',
      fcmToken: 'private-device',
    },
    rideEffectsPending: ['pickup'],
    rideEffectsVersion: 3,
  } as unknown as Booking;
  const repository = {
    findBookingWithTrip: jest.fn().mockResolvedValue(booking),
    findDriverTrip: jest.fn().mockResolvedValue(trip),
    findTripBookings: jest.fn().mockResolvedValue([booking]),
  };
  return {
    repository,
    booking,
    trip,
    service: new RideDeclarationReadsService(
      repository as unknown as RideDeclarationRepository,
    ),
  };
}

describe('ride declaration reads', () => {
  it.each(['driver', 'passenger'])(
    'returns the existing bounded response for the %s',
    async (actor) => {
      const h = fixture();
      const response = await h.service.get('booking', actor);
      expect(response).toEqual({
        bookingId: 'booking',
        tripId: 'trip',
        actor,
        confirmationMode: 'driver_only',
        arrivalAssistance: undefined,
        pickup: {
          status: 'confirmed',
          driver: 'confirm',
          passenger: undefined,
        },
        dropoff: { status: 'none', driver: undefined, passenger: undefined },
      });
      expect(JSON.stringify(response)).not.toMatch(
        /private-|synthetic|rideEffects|passengerId/,
      );
    },
  );
  it('rejects a third party even when the repository returned a valid booking', async () => {
    const h = fixture();
    await expect(h.service.get('booking', 'stranger')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
  it('keeps a missing booking distinct from an unauthorized booking', async () => {
    const h = fixture();
    h.repository.findBookingWithTrip.mockResolvedValue(null);
    await expect(h.service.get('missing', 'passenger')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('checks driver ownership before reading reservations for a trip', async () => {
    const h = fixture();
    h.repository.findDriverTrip.mockResolvedValue(null);
    await expect(
      h.service.getForTrip('trip', 'stranger'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(h.repository.findDriverTrip).toHaveBeenCalledWith(
      'trip',
      'stranger',
    );
    expect(h.repository.findTripBookings).not.toHaveBeenCalled();
  });
  it('maps only bookings from the authorized trip without exposing entities', async () => {
    const h = fixture();
    expect(await h.service.getForTrip('trip', 'driver')).toEqual([
      await h.service.get('booking', 'driver'),
    ]);
    expect(h.repository.findTripBookings).toHaveBeenCalledWith('trip');
  });
});
