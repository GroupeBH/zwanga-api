import { Booking } from '../entities/booking.entity';
import { AutomaticRideEffectsService } from './automatic-ride-effects.service';
import { CacheService } from '../../common/services/cache.service';

describe('automatic confirmation effects ordering', () => {
  function fixture() {
    const calls: string[] = [];
    const action = (name: string, result?: unknown) =>
      jest.fn(async () => {
        calls.push(name);
        return result;
      });
    const booking = {
      id: 'booking',
      tripId: 'trip',
      passengerId: 'passenger',
    } as Booking;
    const notifications = {
      notifyPassengerAboutAutomaticPickupConfirmation:
        action('passenger-pickup'),
      notifyDriverAboutAutomaticPickupConfirmation: action('driver-pickup'),
      notifyPassengerAboutAutomaticNoShow: action('no-show'),
      notifyPassengerAboutAutomaticBoardingUncertain: action('uncertain'),
      notifyPassengerAboutAutomaticDropoffConfirmation:
        action('passenger-dropoff'),
      notifyDriverAboutAutomaticDropoffConfirmation: action('driver-dropoff'),
    };
    const steps = {
      recalculateAvailableSeatsForTrip: action('seats', 4),
      touchTripInteraction: action('touch'),
      notifySelectedEmergencyContacts: action('emergency'),
      notifyDriverEmergencyContactsOnPickup: action('driver-emergency'),
      settlePaymentAfterArrival: action('payment', booking),
      invalidateBookingCaches: action('invalidate'),
    };
    const cache = { del: action('cache') },
      wallet = { awardLoyaltyForCompletedTrip: action('loyalty') };
    const settlements = {
      notifyDriverTripRevenue: action('revenue', { total: 5 }),
    };
    const service = new AutomaticRideEffectsService(
      notifications as any,
      cache as any,
      wallet as any,
      settlements as any,
    );
    const context = {
      recoveredFromNoShow: false,
      wasPickedUp: false,
      wasConfirmedByPassenger: false,
      detectedAt: new Date(),
      detectionMethod: 'automatic_gps',
    };
    return {
      service,
      steps,
      calls,
      booking,
      context,
      notifications,
      cache,
      wallet,
    };
  }
  it('retains recovery, safety, recipient notifications and invalidation order', async () => {
    const f = fixture();
    await f.service.finishAutomaticPickupEffects(
      f.booking,
      { ...f.context, recoveredFromNoShow: true },
      f.steps as any,
    );
    expect(f.calls).toEqual([
      'seats',
      'touch',
      'emergency',
      'driver-emergency',
      'passenger-pickup',
      'driver-pickup',
      'invalidate',
    ]);
    expect(f.steps.settlePaymentAfterArrival).not.toHaveBeenCalled();
  });
  it('does not repeat emergency messages or the passenger-confirmed driver alert', async () => {
    const f = fixture();
    await f.service.finishAutomaticPickupEffects(
      f.booking,
      { ...f.context, wasPickedUp: true, wasConfirmedByPassenger: true },
      f.steps as any,
    );
    expect(f.calls).toEqual(['touch', 'passenger-pickup', 'invalidate']);
  });
  it.each(['no-show', 'uncertain'])(
    'preserves the %s sequence without any debit',
    async (kind) => {
      const f = fixture();
      if (kind === 'no-show')
        await f.service.finishAutomaticNoShowEffects(f.booking, f.steps as any);
      else
        await f.service.finishAutomaticBoardingUncertainEffects(
          f.booking,
          f.steps as any,
        );
      expect(f.calls).toEqual(
        kind === 'no-show'
          ? ['no-show', 'seats', 'touch', 'invalidate']
          : ['seats', 'touch', 'uncertain', 'invalidate'],
      );
      expect(f.steps.settlePaymentAfterArrival).not.toHaveBeenCalled();
    },
  );
  it('waits for settlement and forwards the settled booking to all follow-ups', async () => {
    const f = fixture();
    const saved = { ...f.booking, id: 'settled' } as Booking;
    let finish!: (value: Booking) => void;
    f.steps.settlePaymentAfterArrival.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const pending = f.service.finishAutomaticDropoffEffects(
      f.booking,
      f.steps as any,
    );
    expect(f.calls).toEqual([]);
    finish(saved);
    expect(await pending).toBe(saved);
    expect(f.calls).toEqual([
      'touch',
      'emergency',
      'passenger-dropoff',
      'driver-dropoff',
      'invalidate',
    ]);
    expect(
      f.notifications.notifyDriverAboutAutomaticDropoffConfirmation,
    ).toHaveBeenCalledWith(saved);
    expect(f.steps.invalidateBookingCaches).toHaveBeenCalledWith(saved);
  });
  it('does not announce successful dropoff if settlement fails', async () => {
    const f = fixture();
    f.steps.settlePaymentAfterArrival.mockRejectedValue(
      new Error('settlement failed'),
    );
    await expect(
      f.service.finishAutomaticDropoffEffects(f.booking, f.steps as any),
    ).rejects.toThrow('settlement failed');
    expect(f.calls).toEqual([]);
  });
  it('keeps published-trip loyalty, cache and revenue order', async () => {
    const f = fixture();
    const trip = { id: 'trip', driverId: 'driver' } as any;
    expect(await f.service.finishAutomaticTripCompletionEffects(trip)).toEqual({
      total: 5,
    });
    expect(f.calls).toEqual(['loyalty', 'cache', 'cache', 'cache', 'revenue']);
    expect(f.cache.del.mock.calls).toEqual([
      [CacheService.getTripKey('trip')],
      [CacheService.getTripsListKey()],
      [CacheService.getTripsListKey('all')],
    ]);
  });
  it('does not store per-call follow-ups on the shared singleton', async () => {
    const a = fixture(),
      b = fixture();
    await Promise.all([
      a.service.finishAutomaticNoShowEffects(a.booking, a.steps as any),
      a.service.finishAutomaticBoardingUncertainEffects(
        b.booking,
        b.steps as any,
      ),
    ]);
    expect(a.steps.invalidateBookingCaches).toHaveBeenCalledTimes(1);
    expect(b.steps.invalidateBookingCaches).toHaveBeenCalledTimes(1);
  });
});
