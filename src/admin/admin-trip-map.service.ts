import {
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LocationHistoryService } from '../common/services/location-history.service';
import {
  LIVE_LOCATION_FRESHNESS_MS,
  MAX_LOCATION_CLOCK_SKEW_MS,
} from '../common/utils/tracking-coordinates';
import { GoogleMapsService } from '../google-maps/google-maps.service';

type Coordinate = { lat: number; lng: number };
type MapRow = {
  id: string;
  status: string;
  departureLocation: string;
  arrivalLocation: string;
  departurePoint: { coordinates: number[] } | null;
  arrivalPoint: { coordinates: number[] } | null;
  currentLocation: { coordinates: number[] } | null;
  lastLocationUpdateAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
  driverId: string;
  driverName: string;
  vehicleType: string | null;
  licensePlate: string | null;
};
const COLUMNS = `SELECT t.id,t.status,t."departureLocation",t."arrivalLocation",t."driverId",
  t."lastLocationUpdateAt",t."startedAt",t."completedAt",
  ST_AsGeoJSON(t."departurePoint")::jsonb AS "departurePoint",
  ST_AsGeoJSON(t."arrivalPoint")::jsonb AS "arrivalPoint",
  ST_AsGeoJSON(t."currentLocation")::jsonb AS "currentLocation",
  trim(concat(u."firstName",' ',u."lastName")) AS "driverName",v.type AS "vehicleType",v."licensePlate"
  FROM trips t LEFT JOIN users u ON u.id=t."driverId"::uuid LEFT JOIN vehicles v ON v.id=t."vehicleId"::uuid`;
const date = (value: Date | string | null) =>
  value ? new Date(value).getTime() : NaN;
export function mapCoordinate(
  point: { coordinates: number[] } | null,
): Coordinate | null {
  const [lng, lat] = point?.coordinates ?? [];
  return Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0)
    ? { lat, lng }
    : null;
}
export function mapTrip(row: MapRow, now: number) {
  const point = mapCoordinate(row.currentLocation),
    at = date(row.lastLocationUpdateAt);
  const fresh =
    row.status === 'ongoing' &&
    point &&
    Number.isFinite(at) &&
    now - at <= LIVE_LOCATION_FRESHNESS_MS &&
    at <= now + MAX_LOCATION_CLOCK_SKEW_MS &&
    (!row.startedAt || at >= date(row.startedAt));
  return {
    id: row.id,
    status: row.status,
    departureLocation: row.departureLocation,
    arrivalLocation: row.arrivalLocation,
    departure: mapCoordinate(row.departurePoint),
    arrival: mapCoordinate(row.arrivalPoint),
    currentPosition: fresh ? point : null,
    lastLocationUpdateAt: row.lastLocationUpdateAt,
    positionStatus:
      row.status !== 'ongoing'
        ? 'ended'
        : fresh
          ? 'fresh'
          : point && Number.isFinite(at)
            ? 'stale'
            : 'missing',
    driverId: row.driverId,
    driverName: row.driverName || 'Conducteur indisponible',
    vehicleType: row.vehicleType,
    licensePlate: row.licensePlate,
  };
}

@Injectable()
export class AdminTripMapService {
  constructor(
    private readonly db: DataSource,
    private readonly history: LocationHistoryService,
    private readonly maps: GoogleMapsService,
  ) {}

  async ongoing() {
    // Minimal projection of all ongoing trips; independent of the paginated trip list.
    const rows: MapRow[] = await this.db.query(
      `${COLUMNS} WHERE t.status='ongoing' ORDER BY t.id`,
    );
    const now = Date.now();
    const items = rows.map((row) => mapTrip(row, now));
    return {
      items,
      total: items.length,
      located: items.filter((item) => item.currentPosition).length,
      generatedAt: new Date(now).toISOString(),
      maxAgeSeconds: LIVE_LOCATION_FRESHNESS_MS / 1000,
    };
  }

  private async row(id: string): Promise<MapRow> {
    const [row] = await this.db.query(`${COLUMNS} WHERE t.id=$1`, [id]);
    if (!row) throw new NotFoundException('Trajet introuvable.');
    return row;
  }

  async detail(id: string) {
    const row = await this.row(id),
      now = Date.now();
    const snapshot = await this.history.getDriverLocationHistory(id);
    const start = date(row.startedAt),
      end = row.completedAt ? Math.min(now, date(row.completedAt)) : now;
    const recent = [
      ...(snapshot?.samples ?? []),
      snapshot?.previous,
      snapshot?.current,
    ]
      .filter(
        (point) =>
          point &&
          Number.isFinite(start) &&
          date(point.recordedAt) >= start &&
          date(point.recordedAt) <= end,
      )
      .map((point) => ({
        ...mapCoordinate({ coordinates: [point!.longitude, point!.latitude] }),
        recordedAt: point!.recordedAt,
      }))
      .filter(
        (point): point is Coordinate & { recordedAt: string } =>
          typeof point.lat === 'number' && typeof point.lng === 'number',
      )
      .sort((a, b) => date(a.recordedAt) - date(b.recordedAt))
      .filter(
        (point, index, all) =>
          index === 0 || point.recordedAt !== all[index - 1].recordedAt,
      );
    return {
      trip: mapTrip(row, now),
      recentPositions: recent,
      generatedAt: new Date(now).toISOString(),
      maxAgeSeconds: LIVE_LOCATION_FRESHNESS_MS / 1000,
    };
  }

  async route(id: string) {
    const row = await this.row(id);
    const origin = mapCoordinate(row.departurePoint),
      destination = mapCoordinate(row.arrivalPoint);
    if (!origin || !destination)
      return {
        available: false as const,
        reason: 'missing_coordinates' as const,
      };
    try {
      // Existing Google adapter caches road geometry. Live GPS polling never calls this method.
      const response = await this.maps.getDirections(
        { origin, destination, language: 'fr', alternatives: false },
        { timeoutMs: 8000 },
      );
      const route = response.status === 'OK' ? response.routes?.[0] : undefined;
      if (!route?.overviewPolyline)
        return { available: false as const, reason: 'no_route' as const };
      return {
        available: true as const,
        encodedPolyline: route.overviewPolyline,
        distanceMeters: route.legs.reduce((sum, leg) => sum + leg.distance, 0),
        durationSeconds: route.legs.reduce((sum, leg) => sum + leg.duration, 0),
        copyrights: route.copyrights,
        warnings: route.warnings,
        origin,
        destination,
      };
    } catch (error) {
      if (
        error instanceof BadRequestException &&
        error.message ===
          'Aucun itinéraire trouvé entre le départ et la destination'
      ) {
        return { available: false as const, reason: 'no_route' as const };
      }
      throw new ServiceUnavailableException(
        'L’itinéraire Google Maps est temporairement indisponible.',
      );
    }
  }
}
