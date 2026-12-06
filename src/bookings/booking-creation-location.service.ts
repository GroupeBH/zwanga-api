import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Point } from 'typeorm';
import type { Trip } from '../trips/entities/trip.entity';
import type { CreateBookingDto } from './dto/booking.dto';
import { GoogleMapsService } from '../google-maps/google-maps.service';
import {
  assertBookingPickupNearRoute,
  bookingRouteSignature,
} from './booking-pickup-route';
import {
  buildPointFromCoordinate,
  normalizeLatLngCoordinate,
  normalizeCoordinateForTrip,
  pointToCoordinate,
  isCoordinateAllowedForTrip,
} from '../common/utils/tracking-coordinates';

/** Resolves and validates route inputs before the creation transaction starts. */
@Injectable()
export class BookingCreationLocationService {
  private readonly logger = new Logger(BookingCreationLocationService.name);
  constructor(private readonly googleMapsService: GoogleMapsService) {}
  async resolve(trip: Trip, createBookingDto: CreateBookingDto) {
    // Use trip's departure location as default if passenger origin is not specified
    const passengerOrigin =
      createBookingDto.passengerOrigin || trip.departureLocation;
    const passengerOriginPoint = createBookingDto.passengerOriginCoordinates
      ? this.buildTripScopedPointFromLatLng(
          createBookingDto.passengerOriginCoordinates.latitude,
          createBookingDto.passengerOriginCoordinates.longitude,
          trip,
          'du point de départ passager',
        )
      : createBookingDto.passengerOrigin
        ? this.sanitizePointForTrip(
            await this.geocodeAddressToPoint(
              createBookingDto.passengerOrigin,
              createBookingDto.passengerOriginReference,
              'passenger origin',
            ),
            trip,
          )
        : trip.departurePoint;

    // Validate before creating a booking, reserving seats or touching money. Never call
    // the route provider while holding the trip transaction lock below.
    const validatedRouteSignature = bookingRouteSignature(trip);
    await assertBookingPickupNearRoute(
      trip,
      passengerOriginPoint,
      this.googleMapsService,
    );

    // Use trip's arrival location as default if passenger destination is not specified
    const passengerDestination =
      createBookingDto.passengerDestination || trip.arrivalLocation;
    const passengerDestinationPoint =
      createBookingDto.passengerDestinationCoordinates
        ? this.buildTripScopedPointFromLatLng(
            createBookingDto.passengerDestinationCoordinates.latitude,
            createBookingDto.passengerDestinationCoordinates.longitude,
            trip,
            "de l'arrivée passager",
          )
        : createBookingDto.passengerDestination
          ? this.sanitizePointForTrip(
              await this.geocodeAddressToPoint(
                createBookingDto.passengerDestination,
                createBookingDto.passengerDestinationReference,
                'passenger destination',
              ),
              trip,
            )
          : trip.arrivalPoint;

    return {
      passengerOrigin,
      passengerOriginPoint,
      passengerDestination,
      passengerDestinationPoint,
      validatedRouteSignature,
    };
  }
  private buildPointFromLatLng(
    latitude: number,
    longitude: number,
  ): Point | null {
    const coordinate = normalizeLatLngCoordinate(latitude, longitude);
    return buildPointFromCoordinate(coordinate);
  }

  private buildTripScopedPointFromLatLng(
    latitude: number,
    longitude: number,
    trip: Trip,
    context: string,
  ): Point {
    const coordinate = normalizeCoordinateForTrip(latitude, longitude, trip);
    if (!coordinate) {
      throw new BadRequestException(
        `Coordonnées ${context} invalides ou incoherentes avec le trajet`,
      );
    }

    return buildPointFromCoordinate(coordinate)!;
  }

  private pointToLatLng(
    point?: Point | null,
  ): { latitude: number; longitude: number } | null {
    return pointToCoordinate(point);
  }

  private sanitizePointForTrip(
    point: Point | null | undefined,
    trip: Trip,
  ): Point | null {
    const coordinate = this.pointToLatLng(point);
    if (!coordinate || !isCoordinateAllowedForTrip(coordinate, trip)) {
      return null;
    }

    return buildPointFromCoordinate(coordinate);
  }

  private async geocodeAddressToPoint(
    address?: string | null,
    reference?: string | null,
    context = 'address',
  ): Promise<Point | null> {
    const addressText = address?.trim();
    if (!addressText) {
      return null;
    }

    const referenceText = reference?.trim();
    const queries = referenceText
      ? [`${addressText}, ${referenceText}`, addressText]
      : [addressText];
    let bestResult: {
      lat: number;
      lng: number;
      formattedAddress: string;
      locationType?: string;
      partialMatch?: boolean;
    } | null = null;
    let bestRank = Number.POSITIVE_INFINITY;

    for (const query of queries) {
      try {
        const result = await this.googleMapsService.geocode({
          address: query,
          region: 'CD',
          components: 'country:CD',
        });
        const rank = this.getGeocodePrecisionRank(result);
        if (rank < bestRank) {
          bestResult = result;
          bestRank = rank;
        }
        if (rank === 0) {
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Unable to geocode ${context} "${query}": ${message}`);
      }
    }

    if (!bestResult) {
      return null;
    }

    this.logger.debug(
      `Geocoded ${context} to "${bestResult.formattedAddress}" (${bestResult.locationType ?? 'UNKNOWN'}${bestResult.partialMatch ? ', partial match' : ''})`,
    );
    return this.buildPointFromLatLng(bestResult.lat, bestResult.lng);
  }

  private getGeocodePrecisionRank(result: {
    locationType?: string;
    partialMatch?: boolean;
  }): number {
    const isPrecise = ['ROOFTOP', 'RANGE_INTERPOLATED'].includes(
      result.locationType ?? '',
    );

    if (isPrecise && !result.partialMatch) {
      return 0;
    }
    if (!result.partialMatch) {
      return 1;
    }
    if (isPrecise) {
      return 2;
    }
    return 3;
  }
}
