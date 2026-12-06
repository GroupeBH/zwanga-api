import { Injectable } from '@nestjs/common';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { Trip, TripStatus } from '../../trips/entities/trip.entity';
import { LocationHistoryService } from '../../common/services/location-history.service';
import { hasRecentDestinationPassage } from '../destination-passage';
import { AutomaticTripCompletionRepository } from '../repositories/automatic-trip-completion.repository';
import { AutomaticBoardingService } from './automatic-boarding.service';
import type { TripDestinationSteps } from './automatic-boarding.model';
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
export class AutomaticTripCompletionService {
  private readonly AUTO_PROGRESS_LOCATION_FRESHNESS_MS =
    LIVE_LOCATION_FRESHNESS_MS;
  private readonly AUTO_TRIP_DESTINATION_NOTICE_THRESHOLD_METERS = 25;
  private readonly AUTO_TRIP_DESTINATION_REACHED_THRESHOLD_METERS = 25;
  private readonly AUTO_TRIP_DESTINATION_PASSED_GRACE_METERS = 0;
  private readonly AUTO_TRIP_DESTINATION_COMPLETION_DELAY_MS = 10 * 60 * 1000;
  constructor(
    private readonly repository: AutomaticTripCompletionRepository,
    private readonly locationHistoryService: LocationHistoryService,
    private readonly boarding: AutomaticBoardingService,
  ) {}

  async tryCompleteTripAtDestination(
    tripId: string,
    bookings: Booking[],
    steps: TripDestinationSteps,
  ): Promise<AutomaticRideProgressEvent[]> {
    const trip =
      bookings.find((booking) => booking.trip)?.trip ??
      (await this.repository.findTrip(tripId));
    if (
      !trip ||
      trip.status !== TripStatus.ACTIVE ||
      !trip.currentLocation ||
      !trip.arrivalPoint
    ) {
      return [];
    }

    const now = new Date();
    if (!this.isFreshLocationUpdate(trip.lastLocationUpdateAt, now)) {
      return [];
    }

    const driverDistanceToDestination = this.calculatePointDistanceMeters(
      trip.currentLocation,
      trip.arrivalPoint,
    );
    if (driverDistanceToDestination === null) {
      return [];
    }

    const observedPassage =
      driverDistanceToDestination >
        this.AUTO_TRIP_DESTINATION_REACHED_THRESHOLD_METERS &&
      hasRecentDestinationPassage(
        await this.locationHistoryService.getDriverLocationHistory(trip.id),
        trip.arrivalPoint,
        now,
        trip.startedAt,
      );
    if (
      !observedPassage &&
      driverDistanceToDestination >
        this.AUTO_TRIP_DESTINATION_NOTICE_THRESHOLD_METERS
    ) {
      const reachedAt = trip.destinationReachedAt
        ? new Date(trip.destinationReachedAt).getTime()
        : null;
      const passedDestinationAfterReaching =
        reachedAt !== null &&
        driverDistanceToDestination >
          this.AUTO_TRIP_DESTINATION_REACHED_THRESHOLD_METERS +
            this.AUTO_TRIP_DESTINATION_PASSED_GRACE_METERS;
      const stayedReachedLongEnough =
        reachedAt !== null &&
        Number.isFinite(reachedAt) &&
        now.getTime() - reachedAt >=
          this.AUTO_TRIP_DESTINATION_COMPLETION_DELAY_MS;

      if (!passedDestinationAfterReaching && !stayedReachedLongEnough) {
        return [];
      }

      const bookingEvents = await this.resolveBookingsAtTripDestination(
        bookings,
        trip,
        now,
        steps,
      );
      if (await this.hasUnresolvedAcceptedBookings(trip.id)) {
        return bookingEvents;
      }
      if (
        await this.hasPendingAutomaticBoardingCandidate(bookings, trip, now)
      ) {
        return bookingEvents;
      }
      if (trip.tripRequestId) {
        await steps.completePaidRequest(trip.id);
        return bookingEvents;
      }
      const completed = await this.repository.completePublishedTrip(trip.id, {
        completedAt: trip.completedAt ?? now,
      });
      if (!completed) {
        return bookingEvents;
      }
      trip.status = TripStatus.COMPLETED;
      trip.completedAt = trip.completedAt ?? now;
      await this.repository.persistCompletedTrip(trip);
      const revenueSummary = await steps.afterPublishedCompletion(trip);

      return [
        ...bookingEvents,
        {
          type: 'driver_arrived_destination',
          tripId: trip.id,
          distanceMeters: Math.round(driverDistanceToDestination),
          detectedAt: now.toISOString(),
          revenueSummary: revenueSummary ?? undefined,
        },
      ];
    }

    const shouldNotifyArrival =
      !trip.destinationApproachNotifiedAt &&
      driverDistanceToDestination <=
        this.AUTO_TRIP_DESTINATION_NOTICE_THRESHOLD_METERS;
    const hasReachedDestination =
      observedPassage ||
      driverDistanceToDestination <=
        this.AUTO_TRIP_DESTINATION_REACHED_THRESHOLD_METERS;

    if (hasReachedDestination) {
      const bookingEvents = await this.resolveBookingsAtTripDestination(
        bookings,
        trip,
        now,
        steps,
      );
      if (await this.hasUnresolvedAcceptedBookings(trip.id)) {
        return bookingEvents;
      }
      if (
        await this.hasPendingAutomaticBoardingCandidate(bookings, trip, now)
      ) {
        return bookingEvents;
      }
      const destinationApproachNotifiedAt =
        trip.destinationApproachNotifiedAt ?? now;
      const destinationReachedAt = trip.destinationReachedAt ?? now;
      if (trip.tripRequestId) {
        await this.repository.recordRequestDestination(trip.id, {
          destinationApproachNotifiedAt,
          destinationReachedAt,
        });
        await steps.completePaidRequest(trip.id);
        return bookingEvents;
      }
      const completedAt = trip.completedAt ?? now;
      const completed = await this.repository.completePublishedTrip(trip.id, {
        destinationApproachNotifiedAt,
        destinationReachedAt,
        completedAt,
      });
      if (!completed) {
        return bookingEvents;
      }
      trip.destinationApproachNotifiedAt = destinationApproachNotifiedAt;
      trip.destinationReachedAt = destinationReachedAt;
      trip.status = TripStatus.COMPLETED;
      trip.completedAt = completedAt;
      await this.repository.persistCompletedTrip(trip);
      const revenueSummary = await steps.afterPublishedCompletion(trip);

      return [
        ...bookingEvents,
        {
          type: 'driver_arrived_destination',
          tripId: trip.id,
          distanceMeters: Math.round(driverDistanceToDestination),
          detectedAt: now.toISOString(),
          revenueSummary: revenueSummary ?? undefined,
        },
      ];
    }

    if (!shouldNotifyArrival) {
      return [];
    }

    trip.destinationApproachNotifiedAt = now;
    // A concurrent payment may have completed a request since this GPS snapshot.
    await this.repository.recordDestinationApproach(trip.id, now);

    return [
      {
        type: 'driver_near_destination',
        tripId: trip.id,
        distanceMeters: Math.round(driverDistanceToDestination),
        detectedAt: now.toISOString(),
      },
    ];
  }

  private async resolveBookingsAtTripDestination(
    bookings: Booking[],
    trip: Trip,
    now: Date,
    steps: TripDestinationSteps,
  ): Promise<AutomaticRideProgressEvent[]> {
    const events: AutomaticRideProgressEvent[] = [];

    for (const booking of bookings) {
      if (
        booking.status !== BookingStatus.ACCEPTED ||
        this.hasBookingBeenDroppedOffForTripEnd(booking)
      ) {
        continue;
      }

      if (this.hasBookingBeenPickedUpForRideProgress(booking)) {
        // The common trip arrival is not proof of arrival at an individual
        // passenger's (possibly changed) destination on a shared ride.
        if (booking.passengerDestinationPoint) {
          const distance = this.calculatePointDistanceMeters(
            trip.currentLocation,
            booking.passengerDestinationPoint,
          );
          if (distance === null) continue;
          if (
            distance > this.AUTO_TRIP_DESTINATION_REACHED_THRESHOLD_METERS &&
            !hasRecentDestinationPassage(
              await this.locationHistoryService.getDriverLocationHistory(trip.id),
              booking.passengerDestinationPoint,
              now,
              booking.pickedUpAt ?? booking.pickedUpConfirmedAt ?? trip.startedAt,
            )
          ) continue;
        }
        const dropoffEvent = await steps.completeDropoff(
          booking,
          now,
          'automatic_trip_destination',
        );
        if (dropoffEvent) {
          events.push(dropoffEvent);
        }
        continue;
      }

      const uncertainEvent = await steps.markBoardingUncertain(
        booking,
        trip,
        now,
      );
      if (uncertainEvent) {
        events.push(uncertainEvent);
      }
    }

    return events;
  }

  private async hasUnresolvedAcceptedBookings(
    tripId: string,
  ): Promise<boolean> {
    const acceptedBookings = await this.repository.findAcceptedBookings(tripId);
    return acceptedBookings.some(
      (booking) =>
        booking.status === BookingStatus.ACCEPTED &&
        !this.hasBookingBeenDroppedOffForTripEnd(booking),
    );
  }

  private async hasPendingAutomaticBoardingCandidate(
    bookings: Booking[],
    trip: Trip,
    now: Date,
  ): Promise<boolean> {
    for (const booking of bookings) {
      if (
        ![BookingStatus.ACCEPTED, BookingStatus.NO_SHOW].includes(
          booking.status,
        ) ||
        this.hasBookingBeenPickedUpForRideProgress(booking)
      ) {
        continue;
      }
      if (await this.boarding.hasActiveBoardingCandidate(booking, trip, now)) {
        return true;
      }
    }
    return false;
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
}
