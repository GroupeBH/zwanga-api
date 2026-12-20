import { AutomaticRideProgressService } from './automatic-ride-progress.service';
import { Booking, BookingStatus } from '../entities/booking.entity';
import type {
  AutomaticRideProgressEvent,
  AutomaticRideProgressSteps,
} from './automatic-ride-progress.model';

function fixture() {
  const now = new Date();
  const booking = {
    id: 'booking',
    tripId: 'trip',
    passengerId: 'passenger',
    status: BookingStatus.ACCEPTED,
    trip: {
      driverId: 'driver',
      currentLocation: { type: 'Point', coordinates: [15, -4] },
      lastLocationUpdateAt: now,
    },
    passengerCurrentLocation: { type: 'Point', coordinates: [15, -4] },
    passengerLastLocationUpdateAt: now,
  } as Booking;
  const order: string[] = [];
  const repository = {
    findBookings: jest.fn().mockResolvedValue([booking]),
    enqueue: jest.fn().mockResolvedValue(undefined),
    confirmDropoff: jest.fn(),
  };
  const history = {
    withRideSnapshot: jest.fn(async (_id, _refs, evaluate) => {
      order.push('snapshot');
      return evaluate();
    }),
  };
  const steps = {
    checkAndNotifyDestinationProximity: jest.fn(async () => {
      order.push('proximity');
    }),
    detectPickupAwarenessEvents: jest.fn(() => {
      order.push('awareness');
      return [];
    }),
    tryConfirmAutomaticPickup: jest.fn(async (): Promise<AutomaticRideProgressEvent | null> => {
      order.push('pickup');
      return null;
    }),
    tryConfirmAutomaticNoShow: jest.fn(async (): Promise<AutomaticRideProgressEvent | null> => {
      order.push('noShow');
      return null;
    }),
    detectPassengerDestinationAwarenessEvent: jest.fn(async () => {
      order.push('destination');
      return null;
    }),
    tryConfirmAutomaticDropoff: jest.fn(async (): Promise<AutomaticRideProgressEvent | null> => {
      order.push('dropoff');
      return null;
    }),
    tryCompleteTripAtDestination: jest.fn(async () => {
      order.push('trip');
      return [];
    }),
  } satisfies AutomaticRideProgressSteps;
  return {
    booking,
    repository,
    history,
    steps,
    order,
    service: new AutomaticRideProgressService(repository, history as any),
  };
}

describe('automatic ride progression orchestration', () => {
  it('retains phase order and records the history snapshot before detection', async () => {
    const h = fixture();
    const result = await h.service.evaluate(
      'trip',
      { checkProximity: true, requireRecordedHistory: true },
      h.steps,
    );
    expect(result).toEqual({ tripId: 'trip', events: [] });
    expect(h.order).toEqual([
      'snapshot',
      'proximity',
      'awareness',
      'pickup',
      'noShow',
      'destination',
      'dropoff',
      'trip',
    ]);
    expect(h.repository.findBookings).toHaveBeenCalledWith('trip');
    expect(h.history.withRideSnapshot).toHaveBeenCalledWith(
      'trip',
      [
        {
          bookingId: 'booking',
          passengerId: 'passenger',
          driverId: 'driver',
          driverRecordedAt: h.booking.trip.lastLocationUpdateAt,
          passengerRecordedAt: h.booking.passengerLastLocationUpdateAt,
        },
      ],
      expect.any(Function),
    );
    expect(h.steps.tryCompleteTripAtDestination).toHaveBeenCalledWith('trip', [
      h.booking,
    ]);
  });

  it.each(['pickup', 'noShow'] as const)(
    'stops later booking phases after %s but still evaluates trip completion',
    async (stage) => {
      const h = fixture();
      const event: AutomaticRideProgressEvent = {
        tripId: 'trip',
        bookingId: 'booking',
        type: stage === 'pickup' ? 'pickup_confirmed' : 'passenger_no_show',
      };
      const phase =
        stage === 'pickup'
          ? h.steps.tryConfirmAutomaticPickup
          : h.steps.tryConfirmAutomaticNoShow;
      phase.mockImplementation(async () => {
        h.order.push(stage);
        return event;
      });
      expect((await h.service.evaluate('trip', {}, h.steps)).events).toEqual([
        event,
      ]);
      expect(h.order).toEqual(
        stage === 'pickup'
          ? ['awareness', 'pickup', 'trip']
          : ['awareness', 'pickup', 'noShow', 'trip'],
      );
      expect(h.steps.tryConfirmAutomaticDropoff).not.toHaveBeenCalled();
    },
  );

  it('skips only proximity for stale GPS and never submits stale timestamps as recorded evidence', async () => {
    const h = fixture();
    h.booking.trip.lastLocationUpdateAt = new Date(0);
    h.booking.passengerLastLocationUpdateAt = new Date(0);
    await h.service.evaluate(
      'trip',
      { checkProximity: true, requireRecordedHistory: true },
      h.steps,
    );
    expect(h.steps.checkAndNotifyDestinationProximity).not.toHaveBeenCalled();
    expect(h.steps.tryConfirmAutomaticDropoff).toHaveBeenCalledTimes(1);
    expect(h.history.withRideSnapshot.mock.calls[0][1][0]).toMatchObject({
      driverRecordedAt: null,
      passengerRecordedAt: null,
    });
  });

  it('does not evaluate any phase when required recorded history fails', async () => {
    const h = fixture();
    h.history.withRideSnapshot.mockRejectedValueOnce(
      new Error('history unavailable'),
    );
    await expect(
      h.service.evaluate('trip', { requireRecordedHistory: true }, h.steps),
    ).rejects.toThrow('history unavailable');
    expect(h.order).toEqual([]);
  });

  it('still evaluates the trip destination when there are no bookings', async () => {
    const h = fixture();
    h.repository.findBookings.mockResolvedValue([]);
    await h.service.evaluate('trip', {}, h.steps);
    expect(h.order).toEqual(['trip']);
    expect(h.history.withRideSnapshot).not.toHaveBeenCalled();
  });

  it('waits for the durable enqueue and propagates its failures', async () => {
    const h = fixture();
    let complete!: () => void;
    h.repository.enqueue.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    const ack = jest.fn();
    const pending = h.service.enqueue('trip').then(ack);
    await Promise.resolve();
    expect(ack).not.toHaveBeenCalled();
    complete();
    await pending;
    expect(h.repository.enqueue).toHaveBeenCalledWith('trip');
    h.repository.enqueue.mockRejectedValueOnce(new Error('SQL unavailable'));
    await expect(h.service.enqueue('trip')).rejects.toThrow('SQL unavailable');
  });

  it('coalesces a burst into a fresh reread without replaying events to every follower', async () => {
    jest.useFakeTimers();
    try {
      const h = fixture();
      let release!: (value: Booking[]) => void;
      h.repository.findBookings.mockImplementationOnce(
        () =>
          new Promise<Booking[]>((resolve) => {
            release = resolve;
          }),
      );
      const event: AutomaticRideProgressEvent = {
        type: 'dropoff_confirmed',
        tripId: 'trip',
      };
      h.steps.tryConfirmAutomaticDropoff.mockResolvedValue(event);
      const first = h.service.evaluate('trip', {}, h.steps);
      const queued = Array.from({ length: 10 }, () =>
        h.service.evaluate('trip', {}, h.steps),
      );
      release([h.booking]);
      await first;
      await jest.advanceTimersByTimeAsync(1000);
      const results = await Promise.all(queued);
      expect(h.repository.findBookings).toHaveBeenCalledTimes(2);
      expect(results.filter((result) => result.events.length)).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
