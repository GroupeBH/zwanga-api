import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingStatus,
  BookingPaymentStatus,
} from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import {
  LocationHistoryService,
  type LocationHistorySnapshot,
  type TrackedLocationPoint,
} from '../../common/services/location-history.service';
import {
  BoardingDetectionState,
  evaluateBoardingDetection,
  type BoardingDetectionMetrics,
  type BoardingLocationSample,
} from '../boarding-detection';
import {
  loadBoardingDetectionConfig,
  type BoardingDetectionConfig,
} from '../boarding-detection.config';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';
import { AutomaticBoardingRepository } from '../repositories/automatic-boarding.repository';
import type { AutomaticRideProgressEvent } from './automatic-ride-progress.model';
import type { AfterAutomaticPickup } from './automatic-boarding.model';
import { BookingWaitingService } from '../waiting/booking-waiting.service';
import {
  calculatePointDistanceMeters,
  hasFreshGpsPair,
  type RideProgressPoint as Point,
} from './ride-progress-geometry';
import {
  pointToCoordinate,
  isFreshLocationTimestamp,
  LIVE_LOCATION_FRESHNESS_MS,
} from '../../common/utils/tracking-coordinates';

@Injectable()
export class AutomaticBoardingService {
  private readonly logger = new Logger(AutomaticBoardingService.name);
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly AUTO_PICKUP_DRIVER_ARRIVAL_THRESHOLD_METERS = 80;
  private readonly boardingDetectionConfig: BoardingDetectionConfig;
  constructor(
    private readonly repository: AutomaticBoardingRepository,
    private readonly locationHistoryService: LocationHistoryService,
    configService: ConfigService,
    // Optional so boarding detection can be built without the waiting ledger (unit tests, tools).
    @Optional() private readonly waiting?: BookingWaitingService,
  ) {
    this.boardingDetectionConfig = loadBoardingDetectionConfig(configService);
  }

  async tryConfirmAutomaticPickup(
    booking: Booking,
    afterConfirmed: AfterAutomaticPickup,
  ): Promise<AutomaticRideProgressEvent | null> {
    if (
      !this.canEvaluateAutomaticPickupProgress(booking) ||
      (booking.pickedUp &&
        booking.pickupDetectionMethod === 'manual_driver_confirmation') ||
      (booking.pickedUp && booking.pickedUpConfirmedByPassenger)
    ) {
      return null;
    }

    if (booking.trip?.requiresPassengerKyc) {
      const passengerKycApproved =
        await this.repository.hasApprovedPassengerKyc(booking.passengerId);
      if (!passengerKycApproved) {
        this.logger.warn(
          `Automatic pickup skipped for booking ${booking.id}: passenger KYC is required but not approved`,
        );
        return null;
      }
    }

    const now = new Date();
    const pickupPoint = this.getPickupPoint(booking);
    const driverLocation = booking.trip?.currentLocation ?? null;
    const hasFreshDriverLocation = Boolean(
      driverLocation &&
      this.isFreshLocationUpdate(booking.trip?.lastLocationUpdateAt, now),
    );
    const driverDistanceToPickup = hasFreshDriverLocation
      ? this.calculatePointDistanceMeters(driverLocation, pickupPoint)
      : null;
    const passengerDistanceToPickup =
      booking.passengerCurrentLocation &&
      this.isFreshLocationUpdate(booking.passengerLastLocationUpdateAt, now)
        ? this.calculatePointDistanceMeters(
            booking.passengerCurrentLocation,
            pickupPoint,
          )
        : null;
    const allowCandidateAwayFromPickup = Boolean(
      this.hasFreshGpsPair(booking, now) &&
      driverDistanceToPickup !== null &&
      passengerDistanceToPickup !== null &&
      driverDistanceToPickup >
        this.boardingDetectionConfig.maximumRadiusMeters &&
      passengerDistanceToPickup >
        this.boardingDetectionConfig.maximumRadiusMeters,
    );

    if (
      driverDistanceToPickup !== null &&
      driverDistanceToPickup <=
        this.AUTO_PICKUP_DRIVER_ARRIVAL_THRESHOLD_METERS &&
      !booking.driverPickupArrivedAt
    ) {
      booking.driverPickupArrivedAt = now;
      await this.repository.markDriverArrived(booking.id, now);
      // The passenger learns the waiting rule when the wait starts, not when it becomes paid.
      await this.waiting?.notifyDriverWaiting(booking).catch((error: unknown) =>
        this.logger.warn(`Waiting notice not queued for booking ${booking.id}: ${error instanceof Error ? error.message : String(error)}`),
      );
    }

    const driverId = booking.trip?.driverId;
    if (!driverId) {
      return null;
    }

    const [driverHistory, passengerHistory, existingCandidate] =
      await Promise.all([
        this.locationHistoryService.getDriverLocationHistory(booking.tripId),
        this.locationHistoryService.getPassengerLocationHistory(booking.id),
        this.locationHistoryService.getBoardingCandidate(
          booking.tripId,
          driverId,
          booking.passengerId,
        ),
      ]);
    const candidateForDetection =
      booking.status === BookingStatus.NO_SHOW &&
      existingCandidate?.origin !== 'in_trip_recovery'
        ? null
        : existingCandidate;
    const detection = evaluateBoardingDetection({
      now,
      stateCompatible: this.canEvaluateAutomaticPickupProgress(booking),
      pickupLocation: this.pointToLatLng(pickupPoint),
      driverLocations: this.getBoardingLocationSamples(driverHistory),
      passengerLocations: this.getBoardingLocationSamples(passengerHistory),
      candidate: candidateForDetection,
      allowCandidateAwayFromPickup,
      config: this.boardingDetectionConfig,
    });
    this.logBoardingDetectionEvaluation(booking, detection.metrics);

    if (detection.decision !== 'CONFIRM') {
      if (detection.candidate) {
        await this.locationHistoryService.saveBoardingCandidate(
          booking.tripId,
          driverId,
          booking.passengerId,
          detection.candidate,
        );
      }
      return null;
    }

    const wasPickedUp = booking.pickedUp;
    const wasConfirmedByPassenger = booking.pickedUpConfirmedByPassenger;
    const recoveredFromNoShow = booking.status === BookingStatus.NO_SHOW;
    const pickedUpAt = booking.pickedUpAt ?? now;
    const detectionMethod =
      detection.candidate?.origin === 'in_trip_recovery' || recoveredFromNoShow
        ? 'automatic_shared_movement_late_recovery'
        : 'automatic_shared_movement';
    const paymentAmount = Number(booking.paymentAmount ?? 0);
    const paymentStatusAfterPickup =
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED
        ? BookingPaymentStatus.SUCCEEDED
        : paymentAmount > 0 &&
            [TripPaymentMode.ELECTRONIC, TripPaymentMode.POINTS].includes(
              booking.paymentMode,
            )
          ? BookingPaymentStatus.PENDING
          : BookingPaymentStatus.NOT_REQUIRED;
    const updated = await this.repository.confirmPickup(booking.id, {
      status: BookingStatus.ACCEPTED,
      pickedUp: true,
      pickedUpAt,
      pickupDetectionMethod: detectionMethod,
      rejectionReason: null,
      ...(paymentStatusAfterPickup !== BookingPaymentStatus.SUCCEEDED
        ? {
            paymentStatus: paymentStatusAfterPickup,
            paidAt: null,
            paymentReference: null,
            paymentTransactionId: null,
          }
        : {}),
    });

    if (!updated) {
      if (detection.candidate) {
        await this.locationHistoryService.saveBoardingCandidate(
          booking.tripId,
          driverId,
          booking.passengerId,
          detection.candidate,
        );
      }
      this.logger.debug(
        `Automatic pickup already confirmed for booking ${booking.id}`,
      );
      return null;
    }

    booking.pickedUp = true;
    booking.pickedUpAt = pickedUpAt;
    booking.status = BookingStatus.ACCEPTED;
    booking.pickupDetectionMethod = detectionMethod;
    booking.rejectionReason = null;
    booking.paymentStatus = paymentStatusAfterPickup;
    if (paymentStatusAfterPickup !== BookingPaymentStatus.SUCCEEDED) {
      booking.paidAt = null;
      booking.paymentReference = null;
      booking.paymentTransactionId = null;
    }
    if (detection.candidate) {
      await this.locationHistoryService.saveBoardingCandidate(
        booking.tripId,
        driverId,
        booking.passengerId,
        detection.candidate,
      );
    }
    await this.settlePickupWait(booking, detection.candidate?.createdAt);
    await afterConfirmed(booking, {
      recoveredFromNoShow,
      wasPickedUp,
      wasConfirmedByPassenger,
      detectedAt: now,
      detectionMethod,
    });

    return {
      type: 'pickup_confirmed',
      bookingId: booking.id,
      tripId: booking.tripId,
      passengerId: booking.passengerId,
      detectedAt: now.toISOString(),
      boardingState: BoardingDetectionState.BOARDING_CONFIRMED,
      confidenceScore: detection.metrics.confidenceScore,
      decision: detection.decision,
      rejectionReason: null,
      detectionMethod,
    };
  }

  async hasActiveBoardingCandidate(
    booking: Booking,
    trip: Trip,
    now: Date,
  ): Promise<boolean> {
    if (
      !trip.driverId ||
      !trip.currentLocation ||
      !booking.passengerCurrentLocation ||
      !this.isFreshLocationUpdate(trip.lastLocationUpdateAt, now) ||
      !this.isFreshLocationUpdate(booking.passengerLastLocationUpdateAt, now)
    ) {
      return false;
    }

    const candidate = await this.locationHistoryService.getBoardingCandidate(
      booking.tripId,
      trip.driverId,
      booking.passengerId,
    );
    if (
      !candidate ||
      [
        BoardingDetectionState.BOARDING_CONFIRMED,
        BoardingDetectionState.BOARDING_REJECTED,
        BoardingDetectionState.BOARDING_CANDIDATE_EXPIRED,
      ].includes(candidate.state)
    ) {
      return false;
    }

    const createdAt = new Date(candidate.createdAt).getTime();
    return (
      Number.isFinite(createdAt) &&
      now.getTime() - createdAt <=
        this.boardingDetectionConfig.candidateExpirationMs
    );
  }

  /** Bills the wait at the pickup point up to the moment both phones were first seen together,
   * not up to the later confirmation by shared movement. Never blocks the boarding itself.
   */
  private async settlePickupWait(booking: Booking, togetherSince?: string) {
    if (!this.waiting || booking.pickupWaitSettledAt || !booking.driverPickupArrivedAt) return;
    try {
      const fare = await this.waiting.settlePickupWait(booking.id, togetherSince ? new Date(togetherSince) : null);
      // Later saves of this entity in the same evaluation must carry the new price.
      Object.assign(booking, { pickupWaitSettledAt: new Date() }, fare);
    } catch (error) {
      this.logger.warn(
        `Pickup wait not settled for booking ${booking.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private canEvaluateAutomaticPickupProgress(booking: Booking): boolean {
    return (
      [BookingStatus.ACCEPTED, BookingStatus.NO_SHOW].includes(
        booking.status,
      ) && booking.trip?.status === TripStatus.ACTIVE
    );
  }

  private getBoardingLocationSamples(
    history: LocationHistorySnapshot | null,
  ): BoardingLocationSample[] {
    const samples = history?.samples?.length
      ? history.samples
      : [history?.previous, history?.current].filter(
          (sample): sample is TrackedLocationPoint => Boolean(sample),
        );

    return samples.map((sample) => ({
      latitude: sample.latitude,
      longitude: sample.longitude,
      recordedAt: sample.recordedAt,
      accuracyMeters:
        typeof sample.accuracyMeters === 'number'
          ? sample.accuracyMeters
          : null,
      speedMetersPerSecond:
        typeof sample.speedMetersPerSecond === 'number'
          ? sample.speedMetersPerSecond
          : null,
      headingDegrees:
        typeof sample.headingDegrees === 'number'
          ? sample.headingDegrees
          : null,
    }));
  }

  private logBoardingDetectionEvaluation(
    booking: Booking,
    metrics: BoardingDetectionMetrics,
  ): void {
    this.logger.log(
      JSON.stringify({
        event: 'boarding_detection_evaluation',
        tripId: booking.tripId,
        driverId: booking.trip?.driverId ?? null,
        passengerId: booking.passengerId,
        ...metrics,
      }),
    );
  }

  private getPickupPoint(booking: Booking): Point | null {
    return booking.passengerOriginPoint ?? booking.trip?.departurePoint ?? null;
  }

  private hasFreshGpsPair(booking: Booking, now = new Date()): boolean {
    return hasFreshGpsPair(booking, now);
  }

  private calculatePointDistanceMeters(
    first?: Point | null,
    second?: Point | null,
  ): number | null {
    return calculatePointDistanceMeters(first, second);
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

  private pointToLatLng(
    point?: Point | null,
  ): { latitude: number; longitude: number } | null {
    return pointToCoordinate(point);
  }
}
