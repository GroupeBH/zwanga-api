import { RideAwarenessService } from './progression/ride-awareness.service';
import { BookingStatus } from './entities/booking.entity';

describe('destination proximity eligibility', () => {
  function fixture() {
    const service = Object.create(RideAwarenessService.prototype) as any;
    service.calculateDistanceToDestination = jest.fn().mockResolvedValue(100);
    service.notifications = { notifyDestinationProximity: jest.fn().mockResolvedValue(undefined) };
    service.repository = { claimDestinationProximity: jest.fn().mockResolvedValue(true) };
    service.logger = { log: jest.fn() };
    service.DESTINATION_PROXIMITY_THRESHOLD_METERS = 500;
    const booking = {
      id: 'booking', passengerId: 'passenger', status: BookingStatus.ACCEPTED,
      pickedUp: false, droppedOff: false, destinationProximityNotified: false,
      passengerDestinationPoint: { type: 'Point', coordinates: [15, -4] },
    };
    return { service, booking };
  }

  it('keeps the alert available until the passenger is picked up', async () => {
    const { service, booking } = fixture();
    await service.checkAndNotifyDestinationProximity(booking);
    expect(service.calculateDistanceToDestination).not.toHaveBeenCalled();
    expect(service.repository.claimDestinationProximity).not.toHaveBeenCalled();
    expect(booking.destinationProximityNotified).toBe(false);
    booking.pickedUp = true;
    await service.checkAndNotifyDestinationProximity(booking);
    expect(service.notifications.notifyDestinationProximity).toHaveBeenCalledWith(booking, 100);
    expect(booking.destinationProximityNotified).toBe(true);
  });

  it('does not enqueue proximity after dropoff', async () => {
    const { service, booking } = fixture();
    booking.pickedUp = true;
    booking.droppedOff = true;
    await service.checkAndNotifyDestinationProximity(booking);
    expect(service.repository.claimDestinationProximity).not.toHaveBeenCalled();
    expect(service.notifications.notifyDestinationProximity).not.toHaveBeenCalled();
  });
});
