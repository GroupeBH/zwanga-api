import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { enqueueTransactionalNotification } from '../notifications/transactional-notification';
import { TripsService } from '../trips/trips.service';
import { TripInterruptionReason } from '../trips/entities/trip-interruption.entity';
import { GuestDelivery, onBoard } from './guest-delivery';

export const actions = ['confirm', 'reject', 'wait', 'quote', 'stop'] as const;
export type GuestAction = { action: typeof actions[number]; requestId: string; quoteId?: string };
type Ride = {
  bookingId: string; guestId: string; tripId: string; passengerId: string;
  origin: string; destination: string; pickedUpAt: Date; active: boolean; linked: boolean;
  status: string; driverRequestId: string | null; driverReason: string | null;
  departureDate: Date; startedAt: Date | null; estimatedArrivalDate: Date | null;
  droppedOffAt: Date | null; completedAt: Date | null; numberOfSeats: number;
  originReference: string | null; destinationReference: string | null;
  driver: string; brand: string | null; model: string | null; color: string | null; licensePlate: string | null;
  latitude: number | null; longitude: number | null; lastLocationUpdateAt: Date | null;
  paymentMode: string; paymentStatus: string; paymentAmount: number | null;
  waitingFeeAmount: number; isFree: boolean; requestedAt: Date | null;
  pendingId: string | null; decision: string | null; response: string | null;
};
const base = `FROM guest_ride_access a JOIN bookings b ON a."bookingId"=b.id JOIN trips t ON t.id=b."tripId"`;
const summary = `a."bookingId", a."guestId", b."pickedUpAt", (${onBoard}) AS active,
  coalesce(nullif(b."passengerOrigin",''), t."departureLocation") AS origin,
  coalesce(nullif(b."passengerDestination",''), t."arrivalLocation") AS destination`;

// Only inherit the published landmark and ETA for the corresponding endpoint.
const originalOrigin = `CASE WHEN b."passengerOriginPoint" IS NOT NULL
  THEN ST_Equals(b."passengerOriginPoint"::geometry,t."departurePoint"::geometry)
  ELSE coalesce(nullif(b."passengerOrigin",''),t."departureLocation")=t."departureLocation" END`;
const originalDestination = `CASE WHEN b."passengerDestinationPoint" IS NOT NULL
  THEN ST_Equals(b."passengerDestinationPoint"::geometry,t."arrivalPoint"::geometry)
  ELSE coalesce(nullif(b."passengerDestination",''),t."arrivalLocation")=t."arrivalLocation" END`;

export function guestView(row: Ride) {
  const phase = !row.active ? 'ended' : row.status === 'upcoming' ? 'paused' : 'ongoing';
  const { latitude, longitude, lastLocationUpdateAt } = row;
  const age = lastLocationUpdateAt ? Date.now() - new Date(lastLocationUpdateAt).getTime() : Infinity;
  const fresh = row.active && age >= -5000 && age < 120000 &&
    latitude != null && longitude != null && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  return {
    bookingId: row.bookingId, guestId: row.guestId, phase, linked: row.linked,
    origin: row.origin, destination: row.destination, pickedUpAt: row.pickedUpAt,
    originReference: row.originReference, destinationReference: row.destinationReference,
    departureDate: row.departureDate, startedAt: row.startedAt,
    estimatedArrivalDate: row.active ? row.estimatedArrivalDate : null,
    droppedOffAt: row.droppedOffAt ?? (!row.active ? row.completedAt : null),
    seats: row.numberOfSeats, driver: row.driver,
    vehicle: { brand: row.brand, model: row.model, color: row.color, licensePlate: row.licensePlate },
    location: fresh ? { latitude, longitude, updatedAt: lastLocationUpdateAt } : null,
    payment: {
      mode: row.paymentMode, status: row.paymentStatus,
      amount: row.isFree ? 0 : row.paymentAmount == null ? null : Number(row.paymentAmount),
      waitingFees: Number(row.waitingFeeAmount ?? 0),
    },
    pendingId: row.active ? row.pendingId : null,
    pause: row.active && row.driverRequestId ? {
      id: row.driverRequestId, requestedAt: row.requestedAt, emergency: row.driverReason === 'emergency',
      response: row.response, decision: row.decision,
    } : null,
  };
}

@Injectable()
export class GuestRides {
  constructor(private readonly db: EntityManager, private readonly delivery: GuestDelivery,
    private readonly trips: TripsService) {}

  // A verified, unambiguous telephone is the only matching key. The caller supplies no phone.
  async sync(userId: string) {
    if (!this.delivery.enabled) return [];
    return this.db.transaction(async db => {
      const [user] = await db.query(`SELECT public.zwanga_canonical_phone(u.phone) AS phone FROM users u
        WHERE id=$1 AND u."isActive" AND u."isPhoneVerified" AND u."deletedAt" IS NULL
          AND u.role IN ('passenger','driver') AND u.phone IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM users other WHERE other.id<>u.id
            AND public.zwanga_canonical_phone(other.phone)=public.zwanga_canonical_phone(u.phone))
        FOR SHARE OF u`, [userId]);
      if (!user?.phone) return [];
      const links = await db.query(`WITH linked AS (
        UPDATE guest_ride_access a SET "linkedUserId"=$1,"linkedAt"=now()
        FROM bookings b JOIN trips t ON t.id=b."tripId"
        WHERE b.id=a."bookingId" AND a.phone=$2 AND a."linkedAt" IS NULL
          AND b."passengerId"<>$1 AND t."driverId"<>$1 AND b."isGuestRide" AND b."pickedUp"
          AND a."issuedAt">now()-interval '30 days' AND b.status IN ('accepted','completed')
        RETURNING b.id,b."passengerId",b."tripId",(${onBoard}) AS active
      ) SELECT * FROM linked`, [userId, user.phone]);
      for (const link of links) {
        if (!link.active) continue;
        await enqueueTransactionalNotification(db, {
          eventKey: 'guest-linked:' + link.id, userId: link.passengerId,
          title: 'Votre invité a rejoint Zwanga',
          body: 'Votre invité suit le trajet et répond aux arrêts d’urgence. Vous gardez le suivi et le paiement.',
          data: { type: 'guest_ride_linked', bookingId: link.id, tripId: link.tripId, role: 'passenger' },
        });
      }
      return db.query(`SELECT ${summary} ${base}
        WHERE a."linkedUserId"=$1 AND b."isGuestRide" AND b.status IN ('accepted','completed')
        ORDER BY active DESC, a."issuedAt" DESC LIMIT 50`, [userId]);
    });
  }

  private async find(bookingId: string, userId?: string): Promise<Ride> {
    if (!this.delivery.enabled) throw new ForbiddenException();
    const [ride] = await this.db.query(`SELECT ${summary}, b."tripId", b."passengerId", t.status,
        a."linkedUserId" IS NOT NULL AS linked, p.id AS "pendingId",
        coalesce(nullif(b."passengerOriginReference",''), CASE WHEN ${originalOrigin} THEN t."departureReference" END) AS "originReference",
        coalesce(nullif(b."passengerDestinationReference",''), CASE WHEN ${originalDestination} THEN t."arrivalReference" END) AS "destinationReference",
        t."departureDate", t."startedAt", t."completedAt", b."droppedOffAt", b."numberOfSeats",
        CASE WHEN ${originalDestination}
          THEN t."estimatedArrivalDate" END AS "estimatedArrivalDate",
        trim(concat_ws(' ',u."firstName",left(nullif(u."lastName",''),1)||'.')) AS driver,
        v.brand, v.model, v.color, v."licensePlate", t."lastLocationUpdateAt",
        ST_X(t."currentLocation"::geometry) AS longitude, ST_Y(t."currentLocation"::geometry) AS latitude,
        b."paymentMode", b."paymentStatus", b."paymentAmount", b."waitingFeeAmount", t."isFree",
        d."requestedAt", d.id AS "driverRequestId", d.reason AS "driverReason", c.status AS response, c.decision
      ${base}
      LEFT JOIN users u ON u.id=t."driverId"
      LEFT JOIN vehicles v ON v.id=t."vehicleId"
      LEFT JOIN passenger_trip_interruption_requests p ON p."bookingId"=b.id AND p.status='pending'
      LEFT JOIN driver_trip_interruption_requests d ON d."tripId"=t.id AND d.status IN ('pending','confirmed')
      LEFT JOIN driver_trip_interruption_confirmations c ON c."requestId"=d.id AND c."bookingId"=b.id
      WHERE a."bookingId"=$1 AND b."isGuestRide" AND b."pickedUp"
        AND ($2::uuid IS NULL OR (a."linkedUserId"=$2 AND EXISTS (
          SELECT 1 FROM users u WHERE u.id=$2 AND u."isPhoneVerified" AND u."isActive" AND u."deletedAt" IS NULL
        )))`, [bookingId, userId ?? null]);
    if (!ride) throw new ForbiddenException('Trajet invité indisponible.');
    return ride;
  }

  async read(id: string, userId?: string) {
    return guestView(await this.find(id, userId));
  }

  async act(id: string, input: GuestAction, userId?: string) {
    const row = await this.find(id, userId);
    const { tripId, passengerId, driverRequestId } = row;
    const { action, requestId, quoteId } = input;
    const stale = () => new ConflictException('Le trajet a changé. Actualisez la page.');
    if (!row.active) throw stale();
    if (!actions.includes(action) || row.driverReason !== TripInterruptionReason.EMERGENCY)
      throw new ForbiddenException('Seul un arrêt d’urgence du conducteur peut être validé par l’invité.');
    if (!requestId || requestId !== driverRequestId) throw stale();
    const dto = { bookingId: id, requestId };
    if (row.response === 'pending' && row.status === 'ongoing') {
      if (action === 'confirm') await this.trips.confirmDriverTripInterruption(tripId, passengerId, dto, requestId);
      else if (action === 'reject') await this.trips.rejectDriverTripInterruption(tripId, passengerId, dto, requestId);
      else throw stale();
    } else if (row.response === 'confirmed' && row.status === 'upcoming' && row.decision !== 'stop') {
      if (action === 'quote') {
        const quote = await this.trips.getDriverInterruptionFare(tripId, passengerId, dto);
        return { quoteId: quote.id, amount: quote.passengerAmount, requestId };
      }
      if (action === 'wait' && row.decision === 'wait') return guestView(row);
      if (action !== 'wait' && !(action === 'stop' && quoteId)) throw stale();
      await this.trips.decideDriverInterruption(tripId, passengerId, { ...dto, decision: action, quoteId }, true);
    } else throw stale();
    return this.read(id, userId);
  }
}
