import { Injectable, Logger } from '@nestjs/common';
import { GoogleMapsService } from '../../google-maps/google-maps.service';
import { TravelMode } from '../../google-maps/dto/google-maps.dto';
import { OngoingTripExpiryRepository } from './ongoing-trip-expiry.repository';
import {
  isShortRoadDistance,
  validRoutePoint,
} from './ongoing-trip-expiry.policy';

@Injectable()
export class OngoingTripExpiryService {
  private readonly logger = new Logger(OngoingTripExpiryService.name);
  constructor(
    private readonly repository: OngoingTripExpiryRepository,
    private readonly maps: GoogleMapsService,
  ) {}

  async tick(now = new Date()): Promise<void> {
    let failures = 0,
      expired = 0,
      deferred = 0;
    const candidates = await this.repository.claim(now);
    for (const candidate of candidates) {
      try {
        if (candidate.rule === 'empty') {
          if (await this.repository.expireEmpty(candidate, now)) expired++;
          else {
            await this.repository.defer(candidate, now);
            deferred++;
          }
          continue;
        }
        let meters = NaN;
        if (
          validRoutePoint(candidate.departurePoint) &&
          validRoutePoint(candidate.arrivalPoint)
        ) {
          const [originLng, originLat] = candidate.departurePoint.coordinates;
          const [destinationLng, destinationLat] =
            candidate.arrivalPoint.coordinates;
          const response = await this.maps.getDirections(
            {
              origin: { lat: originLat, lng: originLng },
              destination: { lat: destinationLat, lng: destinationLng },
              mode: TravelMode.DRIVING,
              alternatives: false,
            },
            { timeoutMs: 5000 },
          );
          const legs = response.routes?.[0]?.legs;
          if (
            legs?.length &&
            legs.every(
              (leg) => Number.isFinite(leg.distance) && leg.distance >= 0,
            )
          )
            meters = legs.reduce((sum, leg) => sum + leg.distance, 0);
        }
        if (
          isShortRoadDistance(meters) &&
          (await this.repository.expire(candidate, meters, now))
        )
          expired++;
        else {
          await this.repository.defer(candidate, now);
          deferred++;
        }
      } catch {
        // Never log provider errors (API keys/coordinates) or stop processing other candidates.
        failures++;
        try {
          await this.repository.defer(candidate, now);
        } catch {
          /* Lease expires on its own. */
        }
      }
    }
    if (candidates.length)
      this.logger.log({
        event: 'ongoing_trip_expiry_sweep',
        checked: candidates.length,
        expired,
        deferred,
        failures,
      });
    if (failures) throw new Error('ONGOING_TRIP_EXPIRY_RETRY_REQUIRED');
  }
}
