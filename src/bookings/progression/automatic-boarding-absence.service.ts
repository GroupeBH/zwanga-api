import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Booking,
  BookingStatus,
  BookingPaymentStatus,
} from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import {
  loadBoardingDetectionConfig,
  type BoardingDetectionConfig,
} from '../boarding-detection.config';
import { AutomaticBoardingRepository } from '../repositories/automatic-boarding.repository';
import { AutomaticBoardingService } from './automatic-boarding.service';
import type { AfterAutomaticAbsence } from './automatic-boarding.model';
import type { AutomaticRideProgressEvent } from './automatic-ride-progress.model';
import {
  calculatePointDistanceMeters,
  type RideProgressPoint as Point,
} from './ride-progress-geometry';
import {
  isFreshLocationTimestamp,
  LIVE_LOCATION_FRESHNESS_MS,
} from '../../common/utils/tracking-coordinates';
@Injectable()
export class AutomaticBoardingAbsenceService {
  private readonly logger = new Logger(AutomaticBoardingAbsenceService.name);
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly PICKUP_WAIT_WINDOW_MS = 10 * 60 * 1000;
  private readonly AUTO_NO_SHOW_DRIVER_DEPARTURE_THRESHOLD_METERS = 150;
  private readonly boardingDetectionConfig: BoardingDetectionConfig;
  constructor(
    private readonly repository: AutomaticBoardingRepository,
    private readonly boarding: AutomaticBoardingService,
    configService: ConfigService,
  ) {
    this.boardingDetectionConfig = loadBoardingDetectionConfig(configService);
  }

  async tryConfirmAutomaticNoShow(
    booking: Booking,
    afterConfirmed: AfterAutomaticAbsence,
  ): Promise<AutomaticRideProgressEvent | null> {
    if (
      !this.canEvaluateAutomaticProgress(booking) ||
      this.hasBookingBeenPickedUpForRideProgress(booking) ||
      !booking.driverPickupArrivedAt
    ) {
      return null;
    }

    const now = new Date();
    const arrivedAt = new Date(booking.driverPickupArrivedAt).getTime();
    if (
      !Number.isFinite(arrivedAt) ||
      now.getTime() - arrivedAt < this.PICKUP_WAIT_WINDOW_MS ||
      !booking.trip?.currentLocation ||
      !this.isFreshLocationUpdate(booking.trip.lastLocationUpdateAt, now)
    ) {
      return null;
    }

    const pickupPoint = this.getPickupPoint(booking);
    const driverDistanceFromPickup = this.calculatePointDistanceMeters(
      booking.trip.currentLocation,
      pickupPoint,
    );
    if (
      driverDistanceFromPickup === null ||
      driverDistanceFromPickup <
        this.AUTO_NO_SHOW_DRIVER_DEPARTURE_THRESHOLD_METERS
    ) {
      return null;
    }

    if (
      !booking.passengerCurrentLocation ||
      !this.isFreshLocationUpdate(booking.passengerLastLocationUpdateAt, now)
    ) {
      return null;
    }

    const passengerDistanceFromPickup = this.calculatePointDistanceMeters(
      booking.passengerCurrentLocation,
      pickupPoint,
    );
    const distanceBetweenUsers = this.calculatePointDistanceMeters(
      booking.trip.currentLocation,
      booking.passengerCurrentLocation,
    );
    if (
      passengerDistanceFromPickup === null ||
      passengerDistanceFromPickup >
        this.boardingDetectionConfig.maximumRadiusMeters ||
      distanceBetweenUsers === null ||
      distanceBetweenUsers <= this.boardingDetectionConfig.maximumRadiusMeters
    ) {
      return null;
    }

    const noShowReason = 'automatic_non_boarding';
    const noShowDriverDistanceMeters = Math.round(driverDistanceFromPickup);
    const rejectionReason = 'Passager non embarque detecte automatiquement';
    const preservesSucceededPayment =
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED;
    if (preservesSucceededPayment) {
      this.logger.error(
        `No-show booking ${booking.id} already has a succeeded payment; manual financial review required`,
      );
    }
    const shouldReleaseFirstTripSubsidy = !preservesSucceededPayment;
    const releasedGrossAmount = this.roundMoney(
      Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? 0),
    );
    const releasedPaymentAmount = booking.firstTripSubsidyApplied
      ? releasedGrossAmount
      : this.roundMoney(Number(booking.paymentAmount ?? releasedGrossAmount));

    const updated = await this.repository.markAbsence(
      booking.id,
      booking.passengerLastLocationUpdateAt ?? null,
      {
        status: BookingStatus.NO_SHOW,
        noShowDetectedAt: now,
        noShowReason,
        noShowDriverDistanceMeters,
        rejectionReason,
        ...(shouldReleaseFirstTripSubsidy
          ? {
              grossPaymentAmount: releasedGrossAmount,
              paymentAmount: releasedPaymentAmount,
              firstTripSubsidyApplied: false,
              passengerPaymentRate: null,
              zwangaSubsidyAmount: 0,
            }
          : {}),
        ...(!preservesSucceededPayment
          ? {
              paymentStatus: BookingPaymentStatus.CANCELLED,
              paidAt: null,
              paymentReference: null,
              paymentTransactionId: null,
            }
          : {}),
      },
    );
    if (!updated) {
      return null;
    }

    booking.status = BookingStatus.NO_SHOW;
    booking.noShowDetectedAt = now;
    booking.noShowReason = noShowReason;
    booking.noShowDriverDistanceMeters = noShowDriverDistanceMeters;
    booking.rejectionReason = rejectionReason;
    if (shouldReleaseFirstTripSubsidy) {
      booking.grossPaymentAmount = releasedGrossAmount;
      booking.paymentAmount = releasedPaymentAmount;
      booking.firstTripSubsidyApplied = false;
      booking.passengerPaymentRate = null;
      booking.zwangaSubsidyAmount = 0;
    }
    if (!preservesSucceededPayment) {
      booking.paymentStatus = BookingPaymentStatus.CANCELLED;
      booking.paidAt = null;
      booking.paymentReference = null;
      booking.paymentTransactionId = null;
    }

    const savedBooking = booking;
    await afterConfirmed(savedBooking);

    this.logger.warn(
      JSON.stringify({
        event: 'passenger_no_show_confirmed',
        bookingId: savedBooking.id,
        tripId: savedBooking.tripId,
        passengerId: savedBooking.passengerId,
        detectedAt: now.toISOString(),
        driverDistanceFromPickupMeters: Math.round(driverDistanceFromPickup),
        paymentStatus: savedBooking.paymentStatus,
      }),
    );

    return {
      type: 'passenger_no_show',
      bookingId: savedBooking.id,
      tripId: savedBooking.tripId,
      passengerId: savedBooking.passengerId,
      distanceMeters: Math.round(driverDistanceFromPickup),
      detectedAt: now.toISOString(),
      noShowReason: savedBooking.noShowReason ?? undefined,
    };
  }

  async markAutomaticBoardingUncertain(
    booking: Booking,
    trip: Trip,
    now: Date,
    afterConfirmed: AfterAutomaticAbsence,
  ): Promise<AutomaticRideProgressEvent | null> {
    if (
      booking.status !== BookingStatus.ACCEPTED ||
      this.hasBookingBeenPickedUpForRideProgress(booking)
    ) {
      return null;
    }

    if (await this.boarding.hasActiveBoardingCandidate(booking, trip, now)) {
      return null;
    }

    const driverDistanceFromPickup = this.calculatePointDistanceMeters(
      trip.currentLocation,
      this.getPickupPoint(booking),
    );
    const boardingUncertainReason =
      'trip_destination_reached_without_boarding_evidence';
    const boardingUncertainDriverDistanceMeters =
      driverDistanceFromPickup === null
        ? null
        : Math.round(driverDistanceFromPickup);
    const rejectionReason =
      'Embarquement impossible a confirmer automatiquement avant la fin du trajet';
    const preservesSucceededPayment =
      booking.paymentStatus === BookingPaymentStatus.SUCCEEDED;
    if (preservesSucceededPayment) {
      this.logger.error(
        `Uncertain boarding ${booking.id} already has a succeeded payment; manual financial review required`,
      );
    }
    const shouldReleaseFirstTripSubsidy = !preservesSucceededPayment;
    const releasedGrossAmount = this.roundMoney(
      Number(booking.grossPaymentAmount ?? booking.paymentAmount ?? 0),
    );
    const releasedPaymentAmount = booking.firstTripSubsidyApplied
      ? releasedGrossAmount
      : this.roundMoney(Number(booking.paymentAmount ?? releasedGrossAmount));

    const updated = await this.repository.markAbsence(
      booking.id,
      booking.passengerLastLocationUpdateAt ?? null,
      {
        status: BookingStatus.BOARDING_UNCERTAIN,
        boardingUncertainDetectedAt: now,
        boardingUncertainReason,
        boardingUncertainDriverDistanceMeters,
        rejectionReason,
        ...(shouldReleaseFirstTripSubsidy
          ? {
              grossPaymentAmount: releasedGrossAmount,
              paymentAmount: releasedPaymentAmount,
              firstTripSubsidyApplied: false,
              passengerPaymentRate: null,
              zwangaSubsidyAmount: 0,
            }
          : {}),
        ...(!preservesSucceededPayment
          ? {
              paymentStatus: BookingPaymentStatus.CANCELLED,
              paidAt: null,
              paymentReference: null,
              paymentTransactionId: null,
            }
          : {}),
      },
    );
    if (!updated) {
      return null;
    }

    booking.status = BookingStatus.BOARDING_UNCERTAIN;
    booking.boardingUncertainDetectedAt = now;
    booking.boardingUncertainReason = boardingUncertainReason;
    booking.boardingUncertainDriverDistanceMeters =
      boardingUncertainDriverDistanceMeters;
    booking.rejectionReason = rejectionReason;
    if (shouldReleaseFirstTripSubsidy) {
      booking.grossPaymentAmount = releasedGrossAmount;
      booking.paymentAmount = releasedPaymentAmount;
      booking.firstTripSubsidyApplied = false;
      booking.passengerPaymentRate = null;
      booking.zwangaSubsidyAmount = 0;
    }
    if (!preservesSucceededPayment) {
      booking.paymentStatus = BookingPaymentStatus.CANCELLED;
      booking.paidAt = null;
      booking.paymentReference = null;
      booking.paymentTransactionId = null;
    }

    const savedBooking = booking;
    await afterConfirmed(savedBooking);

    this.logger.warn(
      JSON.stringify({
        event: 'passenger_boarding_uncertain',
        bookingId: savedBooking.id,
        tripId: savedBooking.tripId,
        passengerId: savedBooking.passengerId,
        detectedAt: now.toISOString(),
        reason: savedBooking.boardingUncertainReason,
        paymentStatus: savedBooking.paymentStatus,
      }),
    );

    return {
      type: 'passenger_boarding_uncertain',
      bookingId: savedBooking.id,
      tripId: savedBooking.tripId,
      passengerId: savedBooking.passengerId,
      distanceMeters:
        savedBooking.boardingUncertainDriverDistanceMeters ?? undefined,
      detectedAt: now.toISOString(),
      boardingUncertainReason:
        savedBooking.boardingUncertainReason ?? undefined,
    };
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

  private getPickupPoint(booking: Booking): Point | null {
    return booking.passengerOriginPoint ?? booking.trip?.departurePoint ?? null;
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

  private roundMoney(value: number): number {
    return Math.round(Number(value) * 100) / 100;
  }
}
