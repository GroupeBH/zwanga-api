import { Injectable, Logger } from '@nestjs/common';
import { Booking } from '../entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { CacheService } from '../../common/services/cache.service';
import { WalletService } from '../../wallet/wallet.service';
import {
  DriverSettlementsService,
  type DriverTripRevenueSummary,
} from '../../driver-settlements/driver-settlements.service';
import { RideProgressNotificationsService } from '../notifications/ride-progress-notifications.service';
import type { AutomaticPickupContext } from './automatic-boarding.model';

/** Per-invocation bridge to shared settlement/safety logic still used by manual flows.
 * No connection, transaction, mutable singleton callback, or facade dependency is retained.
 */
export interface AutomaticRideEffectSteps {
  recalculateAvailableSeatsForTrip(tripId: string): Promise<number>;
  touchTripInteraction(tripId: string): Promise<void>;
  notifySelectedEmergencyContacts(
    booking: Booking,
    event: 'pickup' | 'dropoff',
  ): Promise<void>;
  notifyDriverEmergencyContactsOnPickup(booking: Booking): Promise<void>;
  settlePaymentAfterArrival(booking: Booking): Promise<Booking>;
  invalidateBookingCaches(booking: Booking): Promise<void>;
}

@Injectable()
export class AutomaticRideEffectsService {
  private readonly logger = new Logger(AutomaticRideEffectsService.name);
  constructor(
    private readonly notifications: RideProgressNotificationsService,
    private readonly cacheService: CacheService,
    private readonly walletService: WalletService,
    private readonly driverSettlementsService: DriverSettlementsService,
  ) {}

  async finishAutomaticPickupEffects(
    booking: Booking,
    context: AutomaticPickupContext,
    steps: AutomaticRideEffectSteps,
  ): Promise<void> {
    const {
      recoveredFromNoShow,
      wasPickedUp,
      wasConfirmedByPassenger,
      detectedAt,
      detectionMethod,
    } = context;
    if (recoveredFromNoShow) {
      await steps.recalculateAvailableSeatsForTrip(booking.tripId);
    }
    await steps.touchTripInteraction(booking.tripId);

    if (recoveredFromNoShow) {
      this.logger.warn(
        JSON.stringify({
          event: 'passenger_no_show_recovered',
          bookingId: booking.id,
          tripId: booking.tripId,
          passengerId: booking.passengerId,
          detectedAt: detectedAt.toISOString(),
          detectionMethod,
          paymentStatus: booking.paymentStatus,
        }),
      );
    }

    if (!wasPickedUp) {
      await steps.notifySelectedEmergencyContacts(booking, 'pickup');
      await steps.notifyDriverEmergencyContactsOnPickup(booking);
    }

    await this.notifications.notifyPassengerAboutAutomaticPickupConfirmation(
      booking,
    );
    if (!wasConfirmedByPassenger) {
      await this.notifications.notifyDriverAboutAutomaticPickupConfirmation(
        booking,
      );
    }

    await steps.invalidateBookingCaches(booking);
  }

  async finishAutomaticNoShowEffects(
    savedBooking: Booking,
    steps: AutomaticRideEffectSteps,
  ): Promise<void> {
    await this.notifications.notifyPassengerAboutAutomaticNoShow(savedBooking);
    await steps.recalculateAvailableSeatsForTrip(savedBooking.tripId);
    await steps.touchTripInteraction(savedBooking.tripId);
    await steps.invalidateBookingCaches(savedBooking);
  }

  async finishAutomaticBoardingUncertainEffects(
    savedBooking: Booking,
    steps: AutomaticRideEffectSteps,
  ): Promise<void> {
    await steps.recalculateAvailableSeatsForTrip(savedBooking.tripId);
    await steps.touchTripInteraction(savedBooking.tripId);
    await this.notifications.notifyPassengerAboutAutomaticBoardingUncertain(
      savedBooking,
    );
    await steps.invalidateBookingCaches(savedBooking);
  }

  async finishAutomaticTripCompletionEffects(
    trip: Trip,
  ): Promise<DriverTripRevenueSummary | null> {
    await this.walletService.awardLoyaltyForCompletedTrip(trip);
    await this.cacheService.del(CacheService.getTripKey(trip.id));
    await this.cacheService.del(CacheService.getTripsListKey());
    await this.cacheService.del(CacheService.getTripsListKey('all'));
    const revenueSummary =
      await this.driverSettlementsService.notifyDriverTripRevenue(
        trip.driverId,
        trip.id,
      );
    return revenueSummary;
  }

  async finishAutomaticDropoffEffects(
    booking: Booking,
    steps: AutomaticRideEffectSteps,
  ): Promise<Booking> {
    const savedBooking = await steps.settlePaymentAfterArrival(booking);
    await steps.touchTripInteraction(savedBooking.tripId);
    await steps.notifySelectedEmergencyContacts(savedBooking, 'dropoff');
    await this.notifications.notifyPassengerAboutAutomaticDropoffConfirmation(
      savedBooking,
    );
    await this.notifications.notifyDriverAboutAutomaticDropoffConfirmation(
      savedBooking,
    );
    await steps.invalidateBookingCaches(savedBooking);
    return savedBooking;
  }
}
