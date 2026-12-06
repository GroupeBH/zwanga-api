import { BadRequestException } from '@nestjs/common';
import { SelectQueryBuilder } from 'typeorm';
import { Trip } from '../trips/entities/trip.entity';
import { applyTripLifecycleFilter } from './trip-lifecycle-filter';

describe('admin trip lifecycle filter', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const fixture = () => {
    const andWhere = jest.fn();
    return {
      andWhere,
      query: { andWhere } as unknown as SelectQueryBuilder<Trip>,
    };
  };

  it.each([undefined, 'all'])(
    'does not restrict the unfiltered list (%s)',
    (value) => {
      const { query, andWhere } = fixture();
      applyTripLifecycleFilter(query, value, now);
      expect(andWhere).not.toHaveBeenCalled();
    },
  );

  it.each(['upcoming'])(
    'splits %s strictly at the same two-hour boundary',
    (value) => {
      const { query, andWhere } = fixture();
      applyTripLifecycleFilter(query, value, now);
      expect(andWhere.mock.calls).toEqual([
        [
          'trip.status = :lifecycleStoredStatus',
          { lifecycleStoredStatus: 'upcoming' },
        ],
        [
          `trip.departureDate ${value === 'expired' ? '<' : '>='} :lifecycleCutoff`,
          {
            lifecycleCutoff: new Date('2026-12-01T10:00:00Z'),
          },
        ],
      ]);
    },
  );

  it('includes persisted short-trip expirations as well as unstarted expired departures', () => {
    const { query, andWhere } = fixture();
    applyTripLifecycleFilter(query, 'expired', now);
    expect(andWhere).toHaveBeenCalledWith(
      '(trip.status = :expiredStatus OR (trip.status = :lifecycleStoredStatus AND trip.departureDate < :lifecycleCutoff))',
      { expiredStatus: 'expired', lifecycleStoredStatus: 'upcoming', lifecycleCutoff: new Date('2026-12-01T10:00:00Z') },
    );
  });

  it.each(['ongoing', 'completed', 'cancelled'])(
    'does not expire %s trips based on their departure date',
    (value) => {
      const { query, andWhere } = fixture();
      applyTripLifecycleFilter(query, value, now);
      expect(andWhere.mock.calls).toEqual([
        [
          'trip.status = :lifecycleStoredStatus',
          { lifecycleStoredStatus: value },
        ],
      ]);
    },
  );

  it.each(['', 'finished', "completed' OR 1=1 --", ['completed'], {}, null, 1])(
    'rejects invalid state %j',
    (value) => {
      const { query, andWhere } = fixture();
      expect(() => applyTripLifecycleFilter(query, value, now)).toThrow(
        BadRequestException,
      );
      expect(andWhere).not.toHaveBeenCalled();
    },
  );
});
