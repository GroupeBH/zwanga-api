import { BadRequestException } from '@nestjs/common';
import { SelectQueryBuilder } from 'typeorm';
import { Trip, TripStatus } from '../trips/entities/trip.entity';

// Same grace period as the admin's getTripLifecycleStatus. This is a read-only
// classification, not a change to the persisted trip status or mobile discovery.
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
  query.andWhere('trip.status = :lifecycleStoredStatus', {
    lifecycleStoredStatus:
      lifecycleStatus === 'expired' ? TripStatus.PENDING : lifecycleStatus,
  });
  if (lifecycleStatus === 'expired' || lifecycleStatus === 'upcoming') {
    // A single cutoff is shared by the rows and COUNT query, before pagination.
    query.andWhere(
      `trip.departureDate ${lifecycleStatus === 'expired' ? '<' : '>='} :lifecycleCutoff`,
      {
        lifecycleCutoff: new Date(
          now.getTime() - ADMIN_TRIP_EXPIRATION_GRACE_MS,
        ),
      },
    );
  }
}
