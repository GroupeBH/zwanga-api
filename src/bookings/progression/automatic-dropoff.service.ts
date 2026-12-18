import { Injectable, Logger, Optional } from '@nestjs/common';
import { ArrivalAssistanceService } from '../arrival-assistance.service';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { TripStatus } from '../../trips/entities/trip.entity';
import {
  LocationHistoryService,
  type LocationHistorySnapshot,
  type TrackedLocationPoint,
} from '../../common/services/location-history.service';
import {
  buildPointFromCoordinate,
  normalizeLatLngCoordinate,
  pointToCoordinate,
  isFreshLocationTimestamp,
  LIVE_LOCATION_FRESHNESS_MS,
} from '../../common/utils/tracking-coordinates';
import { hasRecentDestinationPassage } from '../destination-passage';
import { AutomaticRideProgressRepository } from '../repositories/automatic-ride-progress.repository';
import {
  calculatePointDistanceMeters,
  hasFreshGpsPair,
  type RideProgressPoint as Point,
} from './ride-progress-geometry';
import type {
  AutomaticRideProgressEvent,
  AfterAutomaticDropoff,
} from './automatic-ride-progress.model';

@Injectable()
export class AutomaticDropoffService {
  private readonly logger = new Logger(AutomaticDropoffService.name);
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly AUTO_PICKUP_MATCH_THRESHOLD_METERS = 25;
  private readonly AUTO_PICKUP_MOVEMENT_THRESHOLD_METERS = 30;
  private readonly AUTO_PICKUP_MAX_HEADING_DELTA_DEGREES = 60;
  private readonly PASSENGER_DESTINATION_NOTICE_THRESHOLD_METERS = 40;
  private readonly AUTO_DROPOFF_DIRECT_CONFIRM_THRESHOLD_METERS = 25;
  private readonly AUTO_DROPOFF_DRIVER_EXIT_THRESHOLD_METERS = 40;
  private readonly AUTO_DROPOFF_PASSENGER_STAY_THRESHOLD_METERS = 40;
  private readonly AUTO_DROPOFF_DRIVER_PASSENGER_SEPARATION_THRESHOLD_METERS = 60;
  constructor(
    private readonly repository: AutomaticRideProgressRepository,
    private readonly locationHistoryService: LocationHistoryService,
    @Optional() private readonly arrivalAssistance?: ArrivalAssistanceService,
  ) {}

  async tryConfirmAutomaticDropoff(
    booking: Booking,
    afterConfirmed: AfterAutomaticDropoff,
  ): Promise<AutomaticRideProgressEvent | null> {
    if (
      !this.canEvaluateAutomaticProgress(booking) ||
      !this.hasBookingBeenPickedUpForRideProgress(booking) ||
      booking.droppedOff
    ) {
      return null;
    }

    const now = new Date();
    const driverLocation = booking.trip?.currentLocation ?? null;
    const dropoffPoint = this.getDropoffPoint(booking);
    if (
      !driverLocation ||
      !dropoffPoint ||
      !this.isFreshLocationUpdate(booking.trip?.lastLocationUpdateAt, now)
    ) {
      return null;
    }

    const driverDistanceToDestination = this.calculatePointDistanceMeters(
      driverLocation,
      dropoffPoint,
    );
    const destinationHistory =
      await this.locationHistoryService.getDriverLocationHistory(
        booking.tripId,
      );
    const passage = hasRecentDestinationPassage(
      destinationHistory,
      dropoffPoint,
      now,
      booking.pickedUpAt ??
        booking.pickedUpConfirmedAt ??
        booking.trip.startedAt,
    );
    if (
      passage ||
      (driverDistanceToDestination !== null &&
        driverDistanceToDestination <=
          this.AUTO_DROPOFF_DIRECT_CONFIRM_THRESHOLD_METERS)
    ) {
      const completed = await this.completeAutomaticDropoff(
        booking,
        now,
        passage
          ? 'automatic_driver_destination_passage'
          : 'automatic_driver_destination',
        afterConfirmed,
      );
      return completed ?? this.observeAssistedArrival(booking, destinationHistory);
    }

    if (
      !booking.passengerDestinationApproachNotifiedAt ||
      !this.hasFreshGpsPair(booking, now)
    ) {
      return this.observeAssistedArrival(booking, destinationHistory);
    }

    const passengerLocation = booking.passengerCurrentLocation ?? null;
    if (!passengerLocation) {
      return this.observeAssistedArrival(booking, destinationHistory);
    }

    const passengerDistanceToDestination = this.calculatePointDistanceMeters(
      passengerLocation,
      dropoffPoint,
    );
    const driverPassengerDistance = this.calculatePointDistanceMeters(
      driverLocation,
      passengerLocation,
    );
    const driverHistory = destinationHistory;
    const passengerHistory =
      await this.locationHistoryService.getPassengerLocationHistory(booking.id);
    if (
      driverDistanceToDestination === null ||
      passengerDistanceToDestination === null ||
      driverPassengerDistance === null ||
      passengerDistanceToDestination >
        this.AUTO_DROPOFF_PASSENGER_STAY_THRESHOLD_METERS ||
      !this.hasDriverContinuedAfterDropoffFromHistory(
        driverHistory,
        dropoffPoint,
        now,
      ) ||
      driverPassengerDistance <
        this.AUTO_DROPOFF_DRIVER_PASSENGER_SEPARATION_THRESHOLD_METERS ||
      this.areDriverAndPassengerMovingTogetherFromHistory(
        driverHistory,
        passengerHistory,
        now,
      )
    ) {
      return this.observeAssistedArrival(booking, destinationHistory);
    }

    return this.completeAutomaticDropoff(
      booking,
      now,
      'automatic_passenger_separation',
      afterConfirmed,
    );
  }

  private async observeAssistedArrival(
    booking: Booking,
    history: LocationHistorySnapshot | null,
  ): Promise<null> {
    // Only after the existing GPS completion rules failed; never delays their success.
    await this.arrivalAssistance?.observe(booking, history).catch(() => {
      this.logger.warn(
        'Arrival assistance temporarily unavailable; GPS progression remains active',
      );
    });
    return null;
  }

  async completeAutomaticDropoff(
    booking: Booking,
    now: Date,
    detectionMethod: string,
    afterConfirmed: AfterAutomaticDropoff,
  ): Promise<AutomaticRideProgressEvent | null> {
    // Includes calls from trip-wide completion: driver's arrival is not proof
    // that this passenger reached their own destination.
    const passengerDistance = this.calculatePointDistanceMeters(
      booking.passengerCurrentLocation, this.getDropoffPoint(booking),
    );
    if (!this.hasFreshGpsPair(booking, now) || passengerDistance === null ||
        passengerDistance > this.AUTO_DROPOFF_PASSENGER_STAY_THRESHOLD_METERS) {
      return null;
    }
    const pickedUpAt = booking.pickedUpAt ?? now;
    const passengerDestinationApproachNotifiedAt =
      booking.passengerDestinationApproachNotifiedAt ?? now;
    const droppedOffAt = booking.droppedOffAt ?? now;
    const dropoffDetectionMethod =
      booking.dropoffDetectionMethod ?? detectionMethod;
    const updated = await this.repository.confirmDropoff(booking.id, {
      pickedUp: true,
      pickedUpAt,
      passengerDestinationApproachNotifiedAt,
      droppedOff: true,
      droppedOffAt,
      dropoffDetectionMethod,
      status: BookingStatus.COMPLETED,
    }, booking.passengerDestinationPoint ?? null);
    if (!updated) {
      this.logger.debug(
        `Automatic dropoff skipped for booking ${booking.id}: state or destination changed`,
      );
      return null;
    }

    booking.pickedUp = true;
    booking.pickedUpAt = pickedUpAt;
    booking.passengerDestinationApproachNotifiedAt =
      passengerDestinationApproachNotifiedAt;
    booking.droppedOff = true;
    booking.droppedOffAt = droppedOffAt;
    booking.dropoffDetectionMethod = dropoffDetectionMethod;
    booking.status = BookingStatus.COMPLETED;

    const savedBooking = await afterConfirmed(booking);

    return {
      type: 'dropoff_confirmed',
      bookingId: savedBooking.id,
      tripId: savedBooking.tripId,
      passengerId: savedBooking.passengerId,
      detectedAt: now.toISOString(),
      detectionMethod,
    };
  }

  private calculatePointDistanceMeters(
    first?: Point | null,
    second?: Point | null,
  ): number | null {
    return calculatePointDistanceMeters(first, second);
  }

  private hasFreshGpsPair(booking: Booking, now = new Date()): boolean {
    return hasFreshGpsPair(booking, now);
  }

  private buildPointFromLatLng(
    latitude: number,
    longitude: number,
  ): Point | null {
    const coordinate = normalizeLatLngCoordinate(latitude, longitude);
    return buildPointFromCoordinate(coordinate);
  }

  private pointToLatLng(
    point?: Point | null,
  ): { latitude: number; longitude: number } | null {
    return pointToCoordinate(point);
  }

  private normalizeHeadingDelta(left: number, right: number): number {
    const delta = Math.abs(((left - right + 540) % 360) - 180);
    return Number.isFinite(delta) ? delta : 180;
  }

  private calculatePointBearingDegrees(
    from?: Point | null,
    to?: Point | null,
  ): number | null {
    const start = this.pointToLatLng(from);
    const end = this.pointToLatLng(to);
    if (!start || !end) {
      return null;
    }

    const startLatitude = (start.latitude * Math.PI) / 180;
    const endLatitude = (end.latitude * Math.PI) / 180;
    const longitudeDelta = ((end.longitude - start.longitude) * Math.PI) / 180;
    const y = Math.sin(longitudeDelta) * Math.cos(endLatitude);
    const x =
      Math.cos(startLatitude) * Math.sin(endLatitude) -
      Math.sin(startLatitude) *
        Math.cos(endLatitude) *
        Math.cos(longitudeDelta);

    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  }

  private buildPointFromTrackedLocation(
    location?: TrackedLocationPoint | null,
  ): Point | null {
    if (!location) {
      return null;
    }

    return this.buildPointFromLatLng(location.latitude, location.longitude);
  }

  private isFreshTrackedLocation(
    location: TrackedLocationPoint | null | undefined,
    now = new Date(),
  ): boolean {
    if (!location?.recordedAt) {
      return false;
    }

    return this.isFreshLocationUpdate(location.recordedAt, now);
  }

  private hasFreshLocationHistoryPair(
    driverHistory: LocationHistorySnapshot | null,
    passengerHistory: LocationHistorySnapshot | null,
    now = new Date(),
  ): boolean {
    return (
      this.isFreshTrackedLocation(driverHistory?.previous, now) &&
      this.isFreshTrackedLocation(driverHistory?.current, now) &&
      this.isFreshTrackedLocation(passengerHistory?.previous, now) &&
      this.isFreshTrackedLocation(passengerHistory?.current, now)
    );
  }

  private areDriverAndPassengerMovingTogetherFromHistory(
    driverHistory: LocationHistorySnapshot | null,
    passengerHistory: LocationHistorySnapshot | null,
    now = new Date(),
  ): boolean {
    if (
      !this.hasFreshLocationHistoryPair(driverHistory, passengerHistory, now)
    ) {
      return false;
    }

    const driverPrevious = this.buildPointFromTrackedLocation(
      driverHistory?.previous,
    );
    const driverCurrent = this.buildPointFromTrackedLocation(
      driverHistory?.current,
    );
    const passengerPrevious = this.buildPointFromTrackedLocation(
      passengerHistory?.previous,
    );
    const passengerCurrent = this.buildPointFromTrackedLocation(
      passengerHistory?.current,
    );
    const driverMovement = this.calculatePointDistanceMeters(
      driverPrevious,
      driverCurrent,
    );
    const passengerMovement = this.calculatePointDistanceMeters(
      passengerPrevious,
      passengerCurrent,
    );
    const currentPhoneDistance = this.calculatePointDistanceMeters(
      driverCurrent,
      passengerCurrent,
    );
    if (
      driverMovement === null ||
      passengerMovement === null ||
      currentPhoneDistance === null ||
      driverMovement < this.AUTO_PICKUP_MOVEMENT_THRESHOLD_METERS ||
      passengerMovement < this.AUTO_PICKUP_MOVEMENT_THRESHOLD_METERS ||
      currentPhoneDistance > this.AUTO_PICKUP_MATCH_THRESHOLD_METERS
    ) {
      return false;
    }

    const driverBearing = this.calculatePointBearingDegrees(
      driverPrevious,
      driverCurrent,
    );
    const passengerBearing = this.calculatePointBearingDegrees(
      passengerPrevious,
      passengerCurrent,
    );
    if (driverBearing === null || passengerBearing === null) {
      return false;
    }

    return (
      this.normalizeHeadingDelta(driverBearing, passengerBearing) <=
      this.AUTO_PICKUP_MAX_HEADING_DELTA_DEGREES
    );
  }

  private hasDriverContinuedAfterDropoffFromHistory(
    driverHistory: LocationHistorySnapshot | null,
    dropoffPoint: Point | null,
    now = new Date(),
  ): boolean {
    if (
      !this.isFreshTrackedLocation(driverHistory?.previous, now) ||
      !this.isFreshTrackedLocation(driverHistory?.current, now)
    ) {
      return false;
    }

    const previousDistance = this.calculatePointDistanceMeters(
      this.buildPointFromTrackedLocation(driverHistory?.previous),
      dropoffPoint,
    );
    const currentDistance = this.calculatePointDistanceMeters(
      this.buildPointFromTrackedLocation(driverHistory?.current),
      dropoffPoint,
    );
    if (previousDistance === null || currentDistance === null) {
      return false;
    }

    return (
      previousDistance <= this.PASSENGER_DESTINATION_NOTICE_THRESHOLD_METERS &&
      currentDistance >= this.AUTO_DROPOFF_DRIVER_EXIT_THRESHOLD_METERS &&
      currentDistance > previousDistance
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

  private canEvaluateAutomaticProgress(booking: Booking): boolean {
    return (
      booking.status === BookingStatus.ACCEPTED &&
      booking.trip?.status === TripStatus.ACTIVE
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

  private getDropoffPoint(booking: Booking): Point | null {
    return (
      booking.passengerDestinationPoint ?? booking.trip?.arrivalPoint ?? null
    );
  }
}
