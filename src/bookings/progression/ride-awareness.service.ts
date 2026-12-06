import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import { RideAwarenessRepository } from '../repositories/ride-awareness.repository';
import { RideProgressNotificationsService } from '../notifications/ride-progress-notifications.service';
import type { AutomaticRideProgressEvent } from './automatic-ride-progress.model';
import {
  calculatePointDistanceMeters,
  hasFreshGpsPair,
  type RideProgressPoint as Point,
} from './ride-progress-geometry';
import {
  isFreshLocationTimestamp,
  LIVE_LOCATION_FRESHNESS_MS,
} from '../../common/utils/tracking-coordinates';

@Injectable()
export class RideAwarenessService {
  private readonly logger = new Logger(RideAwarenessService.name);
  private readonly DESTINATION_PROXIMITY_THRESHOLD_METERS = 1000;
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly AUTO_PICKUP_PASSENGER_READY_THRESHOLD_METERS = 5;
  private readonly AUTO_PICKUP_DRIVER_NEAR_THRESHOLD_METERS = 300;
  private readonly AUTO_PICKUP_DRIVER_ARRIVAL_THRESHOLD_METERS = 80;
  private readonly PICKUP_WAIT_WINDOW_MS = 10 * 60 * 1000;
  private readonly PASSENGER_DESTINATION_NOTICE_THRESHOLD_METERS = 40;
  constructor(
    private readonly repository: RideAwarenessRepository,
    private readonly notifications: RideProgressNotificationsService,
  ) {}

  private buildPickupAwarenessEvent(
    type: 'driver_near_pickup' | 'driver_arrived_pickup' | 'parties_nearby',
    booking: Booking,
    distanceMeters: number,
    now: Date,
  ): AutomaticRideProgressEvent {
    const event: AutomaticRideProgressEvent = {
      type,
      bookingId: booking.id,
      tripId: booking.tripId,
      passengerId: booking.passengerId,
      distanceMeters: Math.round(distanceMeters),
      detectedAt: now.toISOString(),
    };

    if (type === 'driver_arrived_pickup') {
      event.expiresAt = new Date(
        now.getTime() + this.PICKUP_WAIT_WINDOW_MS,
      ).toISOString();
      event.pickupWaitSeconds = Math.round(this.PICKUP_WAIT_WINDOW_MS / 1000);
    }

    return event;
  }

  detectPickupAwarenessEvents(booking: Booking): AutomaticRideProgressEvent[] {
    if (
      !this.canEvaluateAutomaticProgress(booking) ||
      booking.pickedUp ||
      booking.pickedUpConfirmedByPassenger
    ) {
      return [];
    }

    const now = new Date();
    const events: AutomaticRideProgressEvent[] = [];
    const pickupPoint = this.getPickupPoint(booking);

    if (
      pickupPoint &&
      booking.trip?.currentLocation &&
      this.isFreshLocationUpdate(booking.trip.lastLocationUpdateAt, now)
    ) {
      const driverDistanceToPickup = this.calculatePointDistanceMeters(
        booking.trip.currentLocation,
        pickupPoint,
      );

      if (
        driverDistanceToPickup !== null &&
        driverDistanceToPickup <=
          this.AUTO_PICKUP_DRIVER_ARRIVAL_THRESHOLD_METERS
      ) {
        events.push(
          this.buildPickupAwarenessEvent(
            'driver_arrived_pickup',
            booking,
            driverDistanceToPickup,
            now,
          ),
        );
      } else if (
        driverDistanceToPickup !== null &&
        driverDistanceToPickup <= this.AUTO_PICKUP_DRIVER_NEAR_THRESHOLD_METERS
      ) {
        events.push(
          this.buildPickupAwarenessEvent(
            'driver_near_pickup',
            booking,
            driverDistanceToPickup,
            now,
          ),
        );
      }
    }

    if (this.hasFreshGpsPair(booking, now)) {
      const phoneDistance = this.calculatePointDistanceMeters(
        booking.trip.currentLocation,
        booking.passengerCurrentLocation,
      );
      const passengerDistanceToPickup = pickupPoint
        ? this.calculatePointDistanceMeters(
            booking.passengerCurrentLocation,
            pickupPoint,
          )
        : null;
      const nearestReadyDistance = Math.min(
        phoneDistance ?? Number.POSITIVE_INFINITY,
        passengerDistanceToPickup ?? Number.POSITIVE_INFINITY,
      );

      if (
        Number.isFinite(nearestReadyDistance) &&
        nearestReadyDistance <=
          this.AUTO_PICKUP_PASSENGER_READY_THRESHOLD_METERS
      ) {
        events.push(
          this.buildPickupAwarenessEvent(
            'parties_nearby',
            booking,
            nearestReadyDistance,
            now,
          ),
        );
      }
    }

    return events;
  }

  async detectPassengerDestinationAwarenessEvent(
    booking: Booking,
  ): Promise<AutomaticRideProgressEvent | null> {
    if (
      !this.canEvaluateAutomaticProgress(booking) ||
      !this.hasBookingBeenPickedUpForRideProgress(booking) ||
      this.hasBookingBeenDroppedOffForTripEnd(booking) ||
      booking.passengerDestinationApproachNotifiedAt
    ) {
      return null;
    }

    const now = new Date();
    if (
      !booking.trip?.currentLocation ||
      !this.isFreshLocationUpdate(booking.trip.lastLocationUpdateAt, now)
    ) {
      return null;
    }

    const dropoffPoint = this.getDropoffPoint(booking);
    const driverDistanceToDestination = this.calculatePointDistanceMeters(
      booking.trip.currentLocation,
      dropoffPoint,
    );
    if (
      driverDistanceToDestination === null ||
      driverDistanceToDestination >
        this.PASSENGER_DESTINATION_NOTICE_THRESHOLD_METERS
    ) {
      return null;
    }

    const claimed = await this.repository.claimDestinationApproach(
      booking.id,
      now,
    );
    if (!claimed) return null;
    booking.passengerDestinationApproachNotifiedAt = now;
    const savedBooking = booking;

    return {
      type: 'passenger_near_destination',
      bookingId: savedBooking.id,
      tripId: savedBooking.tripId,
      passengerId: savedBooking.passengerId,
      distanceMeters: Math.round(driverDistanceToDestination),
      detectedAt: now.toISOString(),
    };
  }

  async buildPassengerPickupSignal(
    passengerId: string,
    bookingId: string,
  ): Promise<AutomaticRideProgressEvent> {
    const booking = await this.repository.findPassengerBooking(
      bookingId,
      passengerId,
    );

    if (!booking) {
      throw new NotFoundException(
        "Réservation non trouvée ou vous n'êtes pas le passager",
      );
    }

    if (!this.canEvaluateAutomaticProgress(booking)) {
      throw new BadRequestException(
        'Le trajet doit être actif et la réservation acceptée pour vous signaler',
      );
    }

    if (booking.pickedUp || booking.pickedUpConfirmedByPassenger) {
      throw new BadRequestException('La prise en charge est déjà confirmée');
    }

    return {
      type: 'passenger_ready_pickup',
      bookingId: booking.id,
      tripId: booking.tripId,
      passengerId: booking.passengerId,
      detectedAt: new Date().toISOString(),
    };
  }

  async calculateDistanceToDestination(
    booking: Booking,
  ): Promise<number | null> {
    if (
      !booking.passengerCurrentLocation ||
      !booking.passengerDestinationPoint
    ) {
      return null;
    }

    try {
      const rawDistance = await this.repository.distanceToDestination(
        booking.id,
      );
      if (
        typeof rawDistance !== 'number' &&
        (typeof rawDistance !== 'string' || rawDistance.trim() === '')
      ) {
        return null;
      }
      const distance = Number(rawDistance);
      return Number.isFinite(distance) && distance >= 0
        ? Math.round(distance)
        : null;
    } catch (error) {
      this.logger.error(
        `Error calculating distance to destination: ${error.message}`,
        error.stack,
      );
      return null;
    }
  }

  async checkAndNotifyDestinationProximity(booking: Booking): Promise<void> {
    // Do not consume the one-time proximity alert before boarding or after dropoff.
    if (
      booking.status !== BookingStatus.ACCEPTED ||
      !this.hasBookingBeenPickedUpForRideProgress(booking) ||
      this.hasBookingBeenDroppedOffForTripEnd(booking)
    )
      return;

    // Ne pas vérifier si la notification a déjà été envoyée
    if (booking.destinationProximityNotified) {
      return;
    }

    // Vérifier que la destination est définie
    if (!booking.passengerDestinationPoint) {
      return;
    }

    // Calculer la distance
    const distance = await this.calculateDistanceToDestination(booking);

    if (
      distance === null ||
      distance > this.DESTINATION_PROXIMITY_THRESHOLD_METERS
    ) {
      return;
    }

    this.logger.log(
      `Passenger ${booking.passengerId} is ${distance}m away from destination for booking ${booking.id}. Sending notifications.`,
    );

    // Marquer comme notifié et envoyer les notifications
    const claimed = await this.repository.claimDestinationProximity(booking.id);
    if (!claimed) return;
    booking.destinationProximityNotified = true;

    // Envoyer les notifications au conducteur et au passager
    await this.notifications.notifyDestinationProximity(booking, distance);
  }

  private hasFreshGpsPair(booking: Booking, now = new Date()): boolean {
    return hasFreshGpsPair(booking, now);
  }

  private getPickupPoint(booking: Booking): Point | null {
    return booking.passengerOriginPoint ?? booking.trip?.departurePoint ?? null;
  }

  private getDropoffPoint(booking: Booking): Point | null {
    return (
      booking.passengerDestinationPoint ?? booking.trip?.arrivalPoint ?? null
    );
  }

  private hasBookingBeenPickedUpForRideProgress(booking: Booking): boolean {
    return Boolean(
      booking.pickedUp ||
      booking.pickedUpConfirmedByPassenger ||
      booking.pickedUpAt ||
      booking.pickedUpConfirmedAt,
    );
  }

  private hasBookingBeenDroppedOffForTripEnd(booking: Booking): boolean {
    return Boolean(
      booking.status === BookingStatus.COMPLETED ||
      booking.droppedOff ||
      booking.droppedOffConfirmedByPassenger ||
      booking.droppedOffAt ||
      booking.droppedOffConfirmedAt,
    );
  }

  private canEvaluateAutomaticProgress(booking: Booking): boolean {
    return (
      booking.status === BookingStatus.ACCEPTED &&
      booking.trip?.status === TripStatus.ACTIVE
    );
  }

  private isFreshLocationUpdate(
    updatedAt?: Date | string | null,
    now = new Date(),
  ): boolean {
    return isFreshLocationTimestamp(
      updatedAt,
      now,
      this.AUTO_PROGRESS_LOCATION_FRESHNESS_MS,
    );
  }

  private calculatePointDistanceMeters(
    first?: Point | null,
    second?: Point | null,
  ): number | null {
    return calculatePointDistanceMeters(first, second);
  }
}
