import { Body, ConflictException, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Request } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { IsUUID } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { TripRequestsService } from './trip-requests.service';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { TripPaymentMode } from '../payments/enums/trip-payment-mode.enum';
import type { CreateTripRequestDto } from './dto/trip-request.dto';

class AcceptRescue {
  @IsUUID('4') quoteId: string;
}
type Owner = { user: { userId: string } };
const eligible = `
  FROM driver_trip_interruption_confirmations c
  JOIN driver_trip_interruption_requests d ON d.id=c."requestId" AND d."tripId"=c."tripId"
  JOIN bookings b ON b.id=c."bookingId" AND b."tripId"=d."tripId" AND c."passengerId"=b."passengerId"
  JOIN trips t ON t.id=b."tripId" AND d."requestedByDriverId"=t."driverId"
  LEFT JOIN vehicles v ON v.id=t."vehicleId"
  LEFT JOIN ride_rescue_offers o ON o."bookingId"=b.id
  WHERE c."passengerId"=$1 AND c.decision='stop' AND c.status='confirmed'
    AND c."decisionAt">now()-interval '30 minutes' AND d.reason='emergency'
    AND d."requestedLocation" IS NOT NULL AND d."fareLocationRecordedAt" IS NOT NULL
    AND b.status='completed' AND b."droppedOff" AND b."interruptionFareLocked"`;
const destination = `coalesce(nullif(b."passengerDestination",''), t."arrivalLocation")`;
const endPoint = `coalesce(b."passengerDestinationPoint", CASE WHEN ${destination}=t."arrivalLocation" THEN t."arrivalPoint" END)`;

@Controller('ride-rescues')
@Auth()
export class RideRescuesController {
  constructor(private readonly db: EntityManager, private readonly requests: TripRequestsService) {}

  @Get() @SensitiveThrottle(30, 60000) @Header('Cache-Control', 'no-store')
  list(@Request() req: Owner) {
    return this.db.query(`SELECT b.id AS "bookingId", b."isGuestRide" AS guest,
      ${destination} AS destination ${eligible}
      AND o.replacement IS NULL ORDER BY c."decisionAt" DESC LIMIT 10`, [req.user.userId]);
  }

  private async source(userId: string, id: string) {
    const [row] = await this.db.query(`SELECT b.id, t."driverId", b."isGuestRide", b."numberOfSeats", b."paymentMode",
      b."paymentAmount", v.type, ${destination} AS destination, b."passengerDestinationReference",
      ST_X(d."requestedLocation"::geometry) AS x, ST_Y(d."requestedLocation"::geometry) AS y,
      ST_X((${endPoint})::geometry) AS dx, ST_Y((${endPoint})::geometry) AS dy,
      CASE WHEN b."isGuestRide" THEN coalesce(b."guestPassenger", (
        SELECT r."guestPassenger" FROM trip_requests r WHERE r."isGuestRide" AND r."deletedAt" IS NULL
          AND r."tripId"=t.id::text AND r."passengerId"=b."passengerId"
          AND r."selectedDriverId"::text=t."driverId"::text AND r.status='driver_selected'
          ORDER BY r."createdAt" DESC LIMIT 1)) END AS contact,
      o."quoteId", o.price, o.replacement, o."expiresAt">now() AS valid
      ${eligible} AND b.id=$2`, [userId, id]);
    if (!row) throw new ConflictException('Cette reprise n’est plus disponible.');
    if (row.isGuestRide && (!row.contact?.name || !row.contact?.phone))
      throw new ConflictException('Coordonnées de l’invité indisponibles.');
    if (![row.x,row.y,row.dx,row.dy].every(Number.isFinite))
      throw new ConflictException('Point d’arrêt ou destination indisponible.');
    const route = {
      departureLocation: 'Point d’arrêt du trajet', departureCoordinates: [row.x, row.y] as [number, number],
      arrivalCoordinates: [row.dx,row.dy] as [number, number], arrivalLocation: row.destination,
      arrivalReference: row.passengerDestinationReference || undefined,
      numberOfSeats: row.numberOfSeats, paymentMode: (row.paymentMode || TripPaymentMode.CASH) as TripPaymentMode,
      vehicleType: (row.type || VehicleType.CAR) as VehicleType,
    };
    return { row, route };
  }

  @Post(':id/quote') @HttpCode(200) @SensitiveThrottle(10, 60000) @Header('Cache-Control', 'no-store')
  async quote(@Request() req: Owner, @Param('id', ParseUUIDPipe) id: string) {
    const { row, route } = await this.source(req.user.userId, id);
    if (row.replacement) return { requestId: row.replacement };
    if (!row.valid) {
      const price = (await this.requests.recommendPrice(route)).recommendedPricePerSeat;
      if (!price || !Number.isFinite(price) || price <= 0)
        throw new ConflictException('Tarif indisponible. Réessayez.');
      await this.db.query(`INSERT INTO ride_rescue_offers ("bookingId",price,"expiresAt")
        VALUES ($1,$2,now()+interval '5 minutes') ON CONFLICT ("bookingId") DO UPDATE
        SET price=excluded.price, "quoteId"=gen_random_uuid(), "expiresAt"=excluded."expiresAt"
        WHERE ride_rescue_offers.replacement IS NULL AND ride_rescue_offers."expiresAt"<=now()`, [id, price]);
    }
    const [current] = await this.db.query('SELECT * FROM ride_rescue_offers WHERE "bookingId"=$1', [id]);
    if (current.replacement) return { requestId: current.replacement };
    return { quoteId: current.quoteId, expiresAt: current.expiresAt, destination: route.arrivalLocation,
      previous: Number(row.paymentAmount), total: Number(current.price) * route.numberOfSeats, guest: row.isGuestRide,
      seats: route.numberOfSeats, paymentMode: route.paymentMode, vehicleType: route.vehicleType };
  }

  @Post(':id/confirm') @HttpCode(200) @SensitiveThrottle(6, 60000)
  async accept(@Request() req: Owner, @Param('id', ParseUUIDPipe) id: string, @Body() input: AcceptRescue) {
    const owner = req.user.userId;
    const { row, route } = await this.source(owner, id);
    if (row.replacement) return { requestId: row.replacement };
    if (!row.valid || row.quoteId !== input.quoteId) throw new ConflictException('Actualisez le prix avant de confirmer.');
    const dto: CreateTripRequestDto = {
      ...route, immediateDispatch: true, maxPricePerSeat: Number(row.price),
      departureDateMin: new Date(Date.now()+60000).toISOString(),
      departureDateMax: new Date(Date.now()+30*60000).toISOString(),
      ...(row.isGuestRide && { guestPassenger: { name: row.contact.name, phone: row.contact.phone, consent: true as const } }),
    };
    const saved = await this.requests.create(owner, dto, { bookingId: id, driverId: row.driverId, quoteId: input.quoteId });
    return { requestId: saved.id };
  }
}
