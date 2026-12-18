import { Trip } from './entities/trip.entity';
import { DriverTripInterruptionRequest } from './entities/trip-interruption.entity';
import {
  driverInterruptionEvidence,
  freezeDriverInterruptionLocation,
} from './driver-interruption-evidence';

describe('driver interruption server evidence', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const trip = (patch = {}) =>
    ({
      currentLocation: { type: 'Point', coordinates: [15.32, -4.32] },
      lastLocationUpdateAt: now,
      ...patch,
    }) as Trip;
  const request = (source: Trip) =>
    ({
      id: 'request',
      tripId: 'trip',
      requestedByDriverId: 'driver',
      confirmedAt: now,
      ...freezeDriverInterruptionLocation(source, now),
    }) as DriverTripInterruptionRequest;

  it.each([0, 90000])(
    'accepts a valid server point aged %i ms at pause',
    (age) => {
      const result = driverInterruptionEvidence(
        request(trip({ lastLocationUpdateAt: new Date(now.getTime() - age) })),
        now.getTime(),
      );
      expect(result.location.coordinates).toEqual([15.32, -4.32]);
      expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    },
  );
  it.each([
    ['missing point', { currentLocation: null }],
    [
      'bad longitude',
      { currentLocation: { type: 'Point', coordinates: [181, 0] } },
    ],
    [
      'bad latitude',
      { currentLocation: { type: 'Point', coordinates: [0, -91] } },
    ],
    [
      'nonfinite point',
      { currentLocation: { type: 'Point', coordinates: [NaN, Infinity] } },
    ],
    [
      'wrong geometry',
      { currentLocation: { type: 'LineString', coordinates: [15.32, -4.32] } },
    ],
    [
      'extra component',
      { currentLocation: { type: 'Point', coordinates: [15.32, -4.32, 0] } },
    ],
    ['missing timestamp', { lastLocationUpdateAt: null }],
    ['invalid timestamp', { lastLocationUpdateAt: new Date('invalid') }],
    [
      'stale timestamp',
      { lastLocationUpdateAt: new Date(now.getTime() - 90001) },
    ],
    ['future timestamp', { lastLocationUpdateAt: new Date(now.getTime() + 5001) }],
  ])('does not grant financial provenance to %s', (_name, patch) => {
    const frozen = request(trip(patch));
    expect(frozen.requestedLocation).toBeNull();
    expect(frozen.fareLocationRecordedAt).toBeNull();
    expect(() => driverInterruptionEvidence(frozen, now.getTime())).toThrow(
      'position du conducteur',
    );
  });
  it('clones the point and timestamp instead of retaining mutable tracking objects', () => {
    const source = trip();
    const frozen = request(source);
    const proof = driverInterruptionEvidence(frozen, now.getTime());
    source.currentLocation!.coordinates[0] = 99;
    source.lastLocationUpdateAt = new Date(now.getTime() + 1);
    expect(driverInterruptionEvidence(frozen, now.getTime())).toEqual(proof);
    proof.location.coordinates[0] = 33;
    expect(frozen.requestedLocation!.coordinates[0]).toBe(15.32);
  });
  it.each([1, 4999, 5000])('accepts bounded clock skew of %i ms at the agreed pause', (skew) => {
    const frozen = request(trip({ lastLocationUpdateAt: new Date(now.getTime() + skew) }));
    expect(() => driverInterruptionEvidence(frozen, now.getTime())).not.toThrow();
  });
  it('requires a nonfuture pause and binds both the request and the driver', () => {
    const frozen = request(trip());
    expect(() => driverInterruptionEvidence(frozen, now.getTime() - 1)).toThrow(
      'position du conducteur',
    );
    const before = driverInterruptionEvidence(frozen, now.getTime()).revision;
    frozen.id = 'another-request';
    expect(driverInterruptionEvidence(frozen, now.getTime()).revision).not.toBe(
      before,
    );
    frozen.id = 'request';
    frozen.requestedByDriverId = 'another-driver';
    expect(driverInterruptionEvidence(frozen, now.getTime()).revision).not.toBe(
      before,
    );
  });
});
