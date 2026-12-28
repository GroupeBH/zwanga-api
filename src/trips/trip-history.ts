import type { Repository } from 'typeorm';
import type { Trip } from './entities/trip.entity';
import { applyHistorySearch, historyContext, loadHistoryIds, type HistoryPageQuery } from '../common/history-page';
import { ONGOING_EXPIRY_AGE_MS } from './ongoing-expiry/ongoing-trip-expiry.policy';

export function selectTripHistory(repository: Repository<Trip>, driverId: string, options: HistoryPageQuery) {
  const context = historyContext(options, 'trips');
  // A migration can reset the worker's expiry anchor without any driver action.
  // Classify inactive pauses for display only. Keep the cursor's original cutoff.
  const pausedBefore = new Date(Date.parse(context.asOf) - ONGOING_EXPIRY_AGE_MS);
  const query = repository.createQueryBuilder('trip')
    .where('trip.driverId = :driverId', { driverId })
    .andWhere(
      `(trip.status IN (:...closed) OR (trip.status = :upcoming AND (
        (trip.startedAt IS NULL AND trip.departureDate < :asOf)
        OR (trip.startedAt < :pausedBefore AND trip.updatedAt < :pausedBefore)
      )))`,
      { closed: ['completed', 'cancelled', 'expired'], upcoming: 'upcoming', asOf: context.asOf, pausedBefore });
  if (context.search) query.leftJoin('trip.driver', 'driver').leftJoin('trip.vehicle', 'vehicle');
  applyHistorySearch(query, context.search, ['trip.departureLocation', 'trip.arrivalLocation',
    'driver.firstName', 'driver.lastName', 'vehicle.brand', 'vehicle.model', 'trip.description']);
  return loadHistoryIds(query, options, context, 'trip.id', 'trip.departureDate');
}
