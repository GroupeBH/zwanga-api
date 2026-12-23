import { GuestPassengerDto } from '../../trip-requests/guest-passenger';
import { LocationHistorySampleDto } from '../../common/dto/location-history-sample.dto';
import {
  IsArray, ArrayMaxSize,
  IsString,
  IsNotEmpty,
  IsNumber,
  IsInt,
  IsOptional,
  IsEnum,
  Min,
  Max,
  ValidateNested, ValidateIf, IsObject,
  IsBoolean,
  IsDateString,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { BookingStatus } from '../entities/booking.entity';
import { ReportReason } from '../../safety/entities/user-report.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';

export class BookingInvitationResponseDto {
  @IsBoolean() accept: boolean;
}

export class AcceptBookingDto {
  @ApiProperty({ required: false, description: 'Prix proposé par place explicitement accepté, en FC' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99999999)
  acceptedPricePerSeat?: number;
}

class PassengerDestinationCoordinatesDto {
  @ApiProperty({
    description: 'Latitude de la destination du passager',
    example: -4.3276,
  })
  @IsNumber()
  @Min(-90)
  @Max(90)
  @IsNotEmpty()
  latitude: number;

  @ApiProperty({
    description: 'Longitude de la destination du passager',
    example: 15.3136,
  })
  @IsNumber()
  @Min(-180)
  @Max(180)
  @IsNotEmpty()
  longitude: number;
}

class PassengerOriginCoordinatesDto {
  @ApiProperty({
    description: 'Latitude du point de départ du passager',
    example: -4.3276,
  })
  @IsNumber()
  @Min(-90)
  @Max(90)
  @IsNotEmpty()
  latitude: number;

  @ApiProperty({
    description: 'Longitude du point de départ du passager',
    example: 15.3136,
  })
  @IsNumber()
  @Min(-180)
  @Max(180)
  @IsNotEmpty()
  longitude: number;
}

export class CreateBookingDto {
  @ApiProperty({ required: false, type: GuestPassengerDto })
  @ValidateIf((_, value) => value !== undefined)
  @IsObject() @ValidateNested() @Type(() => GuestPassengerDto)
  guestPassenger?: GuestPassengerDto;

  @ApiProperty({ required: false, description: 'Proposition du passager par place en FC, soumise au conducteur' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(99999999)
  proposedPricePerSeat?: number;

  @ApiProperty({ description: 'ID du trajet' })
  @IsString()
  @IsNotEmpty()
  tripId: string;

  @ApiProperty({
    minimum: 1,
    description:
      'Nombre de places à réserver. Jusqu’à 2 sans KYC ; au-delà, le KYC du passager doit être approuvé et les places doivent être disponibles.',
  })
  @IsNumber()
  @Min(1, { message: 'Le nombre de places doit être au moins 1' })
  @IsNotEmpty()
  numberOfSeats: number;

  @ApiProperty({
    description:
      'Point de départ du passager (optionnel - si non spécifié, utilise le point de départ du trajet)',
    required: false,
    example: 'Centre-ville de Kinshasa',
  })
  @IsString()
  @IsOptional()
  passengerOrigin?: string;

  @ApiProperty({
    description:
      'Référence ou repère connu pour faciliter la prise en charge du passager',
    required: false,
    example: 'Devant la pharmacie, portail bleu',
  })
  @IsString()
  @IsOptional()
  passengerOriginReference?: string;

  @ApiProperty({
    description:
      'Coordonnées géographiques du point de départ du passager (optionnel)',
    required: false,
    type: PassengerOriginCoordinatesDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PassengerOriginCoordinatesDto)
  passengerOriginCoordinates?: PassengerOriginCoordinatesDto;

  @ApiProperty({
    description:
      'Destination du passager (optionnel - si non spécifié, utilise la destination du trajet)',
    required: false,
    example: 'Aéroport de Kinshasa',
  })
  @IsString()
  @IsOptional()
  passengerDestination?: string;

  @ApiProperty({
    description:
      "Référence ou repère connu pour faciliter l'arrivée du passager",
    required: false,
    example: 'Entrée principale, près du rond-point',
  })
  @IsString()
  @IsOptional()
  passengerDestinationReference?: string;

  @ApiProperty({
    description:
      'Coordonnées géographiques de la destination du passager (optionnel)',
    required: false,
    type: PassengerDestinationCoordinatesDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => PassengerDestinationCoordinatesDto)
  passengerDestinationCoordinates?: PassengerDestinationCoordinatesDto;

  @ApiProperty({
    required: false,
    enum: TripPaymentMode,
    enumName: 'TripPaymentMode',
    description:
      "Mode choisi à la réservation. Aucun débit n'est effectué avant l'arrivée du passager.",
    example: TripPaymentMode.ELECTRONIC,
  })
  @IsEnum(TripPaymentMode, {
    message: 'Le mode de paiement sélectionné est invalide',
  })
  @IsOptional()
  paymentMode?: TripPaymentMode;
}

export class UpdateBookingStatusDto extends AcceptBookingDto {
  @ApiProperty({ enum: BookingStatus })
  @IsEnum(BookingStatus)
  @IsNotEmpty()
  status: BookingStatus;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  rejectionReason?: string;
}

export class RejectBookingDto {
  @ApiProperty({ example: 'Le véhicule est déjà complet' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class ConfirmPickupDto {
  @ApiProperty({
    description: 'Confirmer la récupération du passager',
    example: true,
  })
  @IsOptional()
  confirmed?: boolean; // Pour compatibilité, mais toujours true quand appelé
}

export class ConfirmDropoffDto {
  @ApiProperty({
    description: "Confirmer ou signaler l'arrivée du passager",
    example: true,
  })
  @IsOptional()
  confirmed?: boolean; // Pour compatibilité, mais toujours true quand appelé
  @ApiProperty({
    required: false,
    enum: TripPaymentMode,
    enumName: 'TripPaymentMode',
    description:
      "Mode de règlement choisi par le passager au moment de signaler son arrivée : paiement électronique, jetons Zwanga ou paiement physique",
    example: TripPaymentMode.CASH,
  })
  @IsEnum(TripPaymentMode, {
    message: 'Le mode de paiement sélectionné est invalide',
  })
  @IsOptional()
  paymentMode?: TripPaymentMode;
}

export class UpdateBookingPaymentModeDto {
  @ApiProperty({
    enum: TripPaymentMode,
    enumName: 'TripPaymentMode',
    description:
      "Nouveau mode de règlement. Avant l'arrivée, ce choix n'effectue aucun débit.",
    example: TripPaymentMode.CASH,
  })
  @IsEnum(TripPaymentMode, {
    message: 'Le mode de paiement sélectionné est invalide',
  })
  @IsNotEmpty()
  paymentMode: TripPaymentMode;
}

export class ReportBookingProblemDto {
  @ApiProperty({ description: 'Raison du signalement', enum: ReportReason })
  @IsEnum(ReportReason)
  @IsNotEmpty()
  reason: ReportReason;

  @ApiProperty({ description: 'Description détaillée du problème' })
  @IsString()
  @IsNotEmpty()
  description: string;
}

export class UpdatePassengerLocationDto {
  @ApiProperty({ required: false, type: [LocationHistorySampleDto], maxItems: 10 })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true })
  @Type(() => LocationHistorySampleDto)
  samples?: LocationHistorySampleDto[];
  @ApiProperty({
    description: 'Latitude de la position actuelle du passager',
    example: -4.3276,
  })
  @IsNumber()
  @Min(-90)
  @Max(90)
  @IsNotEmpty()
  latitude: number;

  @ApiProperty({
    description: 'Longitude de la position actuelle du passager',
    example: 15.3136,
  })
  @IsNumber()
  @Min(-180)
  @Max(180)
  @IsNotEmpty()
  longitude: number;

  @ApiProperty({ required: false, description: 'Precision GPS en metres' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  accuracy?: number;

  @ApiProperty({ required: false, description: 'Vitesse GPS en m/s' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  speed?: number;

  @ApiProperty({ required: false, description: 'Cap GPS en degres' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @ApiProperty({
    required: false,
    description: 'Horodatage ISO de la mesure GPS sur le terminal',
  })
  @IsOptional()
  @IsDateString()
  recordedAt?: string;
}
