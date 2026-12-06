import { BadRequestException } from '@nestjs/common';
import { SelectQueryBuilder } from 'typeorm';
import { Trip, TripStatus } from '../trips/entities/trip.entity';

// Keep the legacy read-only classification of unstarted departures, alongside
// the explicit persisted expiration of short ongoing rides.
export const ADMIN_TRIP_EXPIRATION_GRACE_MS = 2 * 60 * 60 * 1000;

export function applyTripLifecycleFilter(
  query: SelectQueryBuilder<Trip>,
  lifecycleStatus: unknown,
  now = new Date(),
): void {
  if (lifecycleStatus === undefined || lifecycleStatus === 'all') return;
  if (
    typeof lifecycleStatus !== 'string' ||
    ![...Object.values(TripStatus), 'expired'].includes(lifecycleStatus)
  ) {
    throw new BadRequestException('État de trajet invalide');
  }
  if (lifecycleStatus === 'expired') {
    query.andWhere(`(trip.status = :expiredStatus OR (trip.status = :lifecycleStoredStatus AND trip.departureDate < :lifecycleCutoff))`, {
      expiredStatus: TripStatus.EXPIRED, lifecycleStoredStatus: TripStatus.PENDING,
      lifecycleCutoff: new Date(now.getTime() - ADMIN_TRIP_EXPIRATION_GRACE_MS),
    });
    return;
  }
  query.andWhere('trip.status = :lifecycleStoredStatus', {
    lifecycleStoredStatus: lifecycleStatus,
  });
  if (lifecycleStatus === 'upcoming') {
    // A single cutoff is shared by the rows and COUNT query, before pagination.
    query.andWhere(
      'trip.departureDate >= :lifecycleCutoff',
      {
        lifecycleCutoff: new Date(
          now.getTime() - ADMIN_TRIP_EXPIRATION_GRACE_MS,
        ),
      },
    );
  }
}
