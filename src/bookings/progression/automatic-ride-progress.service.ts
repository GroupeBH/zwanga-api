import { Injectable, Logger, Optional } from '@nestjs/common';
import { LocationHistoryService } from '../../common/services/location-history.service';
import { isFreshLocationTimestamp } from '../../common/utils/tracking-coordinates';
import { Booking, BookingStatus } from '../entities/booking.entity';
import { CoalescedRideProgress } from '../coalesced-ride-progress';
import { AutomaticRideProgressRepository } from '../repositories/automatic-ride-progress.repository';
import { hasFreshGpsPair } from './ride-progress-geometry';
import { BookingWaitingProgressService } from '../waiting/booking-waiting-progress.service';
import {
  AutomaticRideProgressOptions,
  AutomaticRideProgressResult,
  AutomaticRideProgressSteps,
} from './automatic-ride-progress.model';

@Injectable()
export class AutomaticRideProgressService {
  private readonly logger = new Logger(AutomaticRideProgressService.name);
  private readonly evaluations =
    new CoalescedRideProgress<AutomaticRideProgressResult>(1000);
  constructor(
    private readonly repository: AutomaticRideProgressRepository,
    private readonly locationHistoryService: LocationHistoryService,
    // Optional so the progression can be built without the waiting ledger (unit tests, tools).
    @Optional() private readonly waiting?: BookingWaitingProgressService,
  ) {}

  enqueue(tripId: string): Promise<void> {
    return this.repository.enqueue(tripId);
  }

  evaluate(
    tripId: string,
    options: AutomaticRideProgressOptions,
    steps: AutomaticRideProgressSteps,
  ): Promise<AutomaticRideProgressResult> {
    return this.evaluations.run(tripId, () =>
      this.evaluateUnlocked(tripId, options, steps),
    );
  }

  private async evaluateUnlocked(
    tripId: string,
    options: AutomaticRideProgressOptions,
    steps: AutomaticRideProgressSteps,
  ): Promise<AutomaticRideProgressResult> {
    const bookings = await this.repository.findBookings(tripId);
    const evaluate = () =>
      this.evaluateBookings(tripId, bookings, options, steps);
    if (options.requireRecordedHistory) {
      return this.locationHistoryService.withRideSnapshot(
        tripId,
        bookings.map((booking) => ({
          bookingId: booking.id,
          passengerId: booking.passengerId,
          driverId: booking.trip.driverId,
          driverRecordedAt: isFreshLocationTimestamp(
            booking.trip.lastLocationUpdateAt,
          )
            ? booking.trip.lastLocationUpdateAt
            : null,
          passengerRecordedAt: isFreshLocationTimestamp(
            booking.passengerLastLocationUpdateAt,
          )
            ? booking.passengerLastLocationUpdateAt
            : null,
        })),
        evaluate,
      );
    }
    return evaluate();
  }

  private async evaluateBookings(
    tripId: string,
    bookings: Booking[],
    options: AutomaticRideProgressOptions,
    steps: AutomaticRideProgressSteps,
  ): Promise<AutomaticRideProgressResult> {
    const result: AutomaticRideProgressResult = { tripId, events: [] };

    for (const booking of bookings) {
      // Before drop-off detection: a stop left behind is closed and billed while the price can still change.
      await this.waiting?.onRideProgress(booking);
      if (
        options.checkProximity &&
        booking.status === BookingStatus.ACCEPTED &&
        hasFreshGpsPair(booking)
      ) {
        await steps.checkAndNotifyDestinationProximity(booking);
      }
      result.events.push(...steps.detectPickupAwarenessEvents(booking));

      const pickupEvent = await steps.tryConfirmAutomaticPickup(booking);
      if (pickupEvent) {
        result.events.push(pickupEvent);
        continue;
      }

      const noShowEvent = await steps.tryConfirmAutomaticNoShow(booking);
      if (noShowEvent) {
        result.events.push(noShowEvent);
        continue;
      }

      const destinationAwarenessEvent =
        await steps.detectPassengerDestinationAwarenessEvent(booking);
      if (destinationAwarenessEvent) {
        result.events.push(destinationAwarenessEvent);
      }

      const dropoffEvent = await steps.tryConfirmAutomaticDropoff(booking);
      if (dropoffEvent) {
        result.events.push(dropoffEvent);
      }
    }

    const tripDestinationEvent = await steps.tryCompleteTripAtDestination(
      tripId,
      bookings,
    );
    result.events.push(...tripDestinationEvent);

    if (result.events.length > 0) {
      this.logger.log(
        `Automatic ride progress updated for trip ${tripId}: ${result.events
          .map((event) => `${event.type}:${event.bookingId ?? event.tripId}`)
          .join(', ')}`,
      );
    }

    return result;
  }
}
