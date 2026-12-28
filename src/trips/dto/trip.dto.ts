import { LocationHistorySampleDto } from '../../common/dto/location-history-sample.dto';
import {
  ValidateNested,
  IsString,
  IsNotEmpty,
  IsNumber,
  IsDateString,
  IsOptional,
  IsEnum,
  IsBoolean,
  Min,
  Max,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  IsUUID,
  IsInt,
  Matches,
  IsIn,
  MaxLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { TripStatus } from '../entities/trip.entity';
import { RecurringTripTemplateStatus } from '../entities/recurring-trip-template.entity';
import { TripPaymentMode } from '../../payments/enums/trip-payment-mode.enum';

export class CreateTripDto {
  @ApiProperty({ required: false, enum: TripPaymentMode, isArray: true })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3) @IsEnum(TripPaymentMode, { each: true })
  acceptedPaymentModes?: TripPaymentMode[];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  departureLocation: string;

  @ApiProperty({
    required: false,
    description:
      'Référence ou repère connu donné par le conducteur pour le départ',
    example: 'Devant la station, côté parking',
  })
  @IsString()
  @IsOptional()
  departureReference?: string;

  @ApiProperty({
    description: 'Coordonnées du point de départ [longitude, latitude]',
    example: [15.2663, -4.325],
    minItems: 2,
    maxItems: 2,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  departureCoordinates?: [number, number];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  arrivalLocation: string;

  @ApiProperty({
    required: false,
    description:
      "Référence ou repère connu donné par le conducteur pour l'arrivée",
    example: 'Entrée principale, près du rond-point',
  })
  @IsString()
  @IsOptional()
  arrivalReference?: string;

  @ApiProperty({
    description: 'Coordonnées du point d’arrivée [longitude, latitude]',
    example: [15.3222, -4.4419],
    minItems: 2,
    maxItems: 2,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  arrivalCoordinates?: [number, number];

  @ApiProperty()
  @IsDateString()
  @IsNotEmpty()
  departureDate: string;

  @ApiProperty({
    minimum: 1,
    description:
      'Nombre total de places disponibles. Maximum 2 pour une moto à 2 roues et 3 pour une moto à 3 roues.',
  })
  @IsNumber()
  @Min(1)
  @IsNotEmpty()
  totalSeats: number;

  @ApiProperty({
    minimum: 0,
    description:
      'Prix par place en francs congolais. Mettre 0 pour un trajet gratuit.',
    example: 0,
  })
  @IsNumber()
  @Min(0)
  pricePerSeat: number;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Indique si le trajet est gratuit. Si true, pricePerSeat sera automatiquement mis à 0.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  isFree?: boolean;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Exige que chaque passager ait un KYC approuvé avant de réserver ou embarquer.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresPassengerKyc?: boolean;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    required: false,
    description:
      'ID du véhicule à associer au trajet (doit appartenir au driver)',
  })
  @IsString()
  @IsOptional()
  vehicleId?: string;
}

export class TripDiscoveryPageDto {
  @IsOptional() @IsIn(['next', 'previous'])
  direction?: 'next' | 'previous';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number;
  @IsOptional() @IsString() @MaxLength(1024)
  cursor?: string;
  @IsOptional() @IsIn(['price', 'date', 'nearby', 'soonest'])
  sort?: 'price' | 'date' | 'nearby' | 'soonest';
}

// GET query arrays can arrive as CSV or repeated string parameters. Leave
// malformed values intact so the usual validators reject them (never coerce
// empty strings, booleans, null entries or objects to numeric coordinates).
function parseSearchCoordinates(value: unknown): unknown {
  const coordinates = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(coordinates)) return coordinates;
  return coordinates.map(coordinate => {
    if (typeof coordinate !== 'string') return coordinate;
    const decimal = coordinate.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal)) return coordinate;
    const number = Number(decimal);
    return Number.isFinite(number) ? number : coordinate;
  });
}

export class SearchTripsDto extends TripDiscoveryPageDto {
  @ApiProperty({ required: false, description: 'Origine du tri de proximité [longitude, latitude], sans filtre de rayon. Utilisée par soonest après la date de départ.' })
  @Transform(({ value }) => parseSearchCoordinates(value), { toClassOnly: true })
  @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(2)
  @IsNumber({}, { each: true }) @Min(-180, { each: true }) @Max(180, { each: true })
  sortOriginCoordinates?: [number, number];

  @ApiProperty({
    required: false,
    description:
      "Mots-clés de recherche. Chaque mot est testé sur l'adresse de départ ou d'arrivée.",
    example: 'gombe aeroport',
  })
  @IsString()
  @IsOptional()
  keywords?: string;

  @ApiProperty({
    required: false,
    description: 'Nom du lieu de départ (recherche textuelle)',
  })
  @IsString()
  @IsOptional()
  departureLocation?: string;

  @ApiProperty({
    required: false,
    description:
      'Coordonnées du point de départ [longitude, latitude], ou longitude,latitude en query string. Peut être utilisé seul ou avec arrivalCoordinates.',
    example: [15.2663, -4.325],
  })
  @Transform(({ value }) => parseSearchCoordinates(value), { toClassOnly: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  departureCoordinates?: [number, number];

  @ApiProperty({
    required: false,
    description: "Nom du lieu d'arrivée (recherche textuelle)",
  })
  @IsString()
  @IsOptional()
  arrivalLocation?: string;

  @ApiProperty({
    required: false,
    description:
      "Coordonnées du point d'arrivée [longitude, latitude], ou longitude,latitude en query string. Peut être utilisé seul ou avec departureCoordinates.",
    example: [15.3222, -4.4419],
  })
  @Transform(({ value }) => parseSearchCoordinates(value), { toClassOnly: true })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  arrivalCoordinates?: [number, number];

  @ApiProperty({
    required: false,
    minimum: 1,
    description:
      'Rayon de recherche autour du point de départ en kilomètres (défaut: 50 km). Optionnel si departureCoordinates est fourni.',
    default: 50,
  })
  @IsNumber()
  @Min(1)
  @IsOptional()
  departureRadiusKm?: number;

  @ApiProperty({
    required: false,
    minimum: 1,
    description:
      "Rayon de recherche autour du point d'arrivée en kilomètres (défaut: 50 km). Optionnel si arrivalCoordinates est fourni.",
    default: 50,
  })
  @IsNumber()
  @Min(1)
  @IsOptional()
  arrivalRadiusKm?: number;

  @ApiProperty({ required: false })
  @IsDateString()
  @IsOptional()
  departureDate?: string;

  @ApiProperty({ required: false, minimum: 1 })
  @IsNumber()
  @Min(1)
  @IsOptional()
  minSeats?: number;

  @ApiProperty({ required: false, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  maxPrice?: number;

  @ApiProperty({
    required: false,
    description: 'Filtrer uniquement les trajets gratuits',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  isFree?: boolean;
}

export class UpdateTripDto {
  @ApiProperty({ required: false, description: 'Version of the pause being cancelled' })
  @IsOptional()
  @IsDateString()
  expectedPauseUpdatedAt?: string;

  @ApiProperty({ required: false, enum: TripPaymentMode, isArray: true })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3) @IsEnum(TripPaymentMode, { each: true })
  acceptedPaymentModes?: TripPaymentMode[];

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  departureLocation?: string;

  @ApiProperty({
    required: false,
    description:
      'Référence ou repère connu donné par le conducteur pour le départ',
  })
  @IsString()
  @IsOptional()
  departureReference?: string;

  @ApiProperty({
    required: false,
    description: 'Nouvelles coordonnées de départ [longitude, latitude]',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  departureCoordinates?: [number, number];

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  arrivalLocation?: string;

  @ApiProperty({
    required: false,
    description:
      "Référence ou repère connu donné par le conducteur pour l'arrivée",
  })
  @IsString()
  @IsOptional()
  arrivalReference?: string;

  @ApiProperty({
    required: false,
    description: 'Nouvelles coordonnées d’arrivée [longitude, latitude]',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @Min(-180, { each: true })
  @Max(180, { each: true })
  arrivalCoordinates?: [number, number];

  @ApiProperty({ required: false })
  @IsDateString()
  @IsOptional()
  departureDate?: string;

  @ApiProperty({
    required: false,
    minimum: 1,
    description:
      'Nombre total de places (si modifié, availableSeats sera recalculé). Maximum 2 pour une moto à 2 roues et 3 pour une moto à 3 roues.',
  })
  @IsNumber()
  @Min(1)
  @IsOptional()
  totalSeats?: number;

  @ApiProperty({ required: false, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  pricePerSeat?: number;

  @ApiProperty({
    required: false,
    description:
      'Indique si le trajet est gratuit. Si true, pricePerSeat sera automatiquement mis à 0.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  isFree?: boolean;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Exige que chaque passager ait un KYC approuvé avant de réserver ou embarquer.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresPassengerKyc?: boolean;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    required: false,
    enum: TripStatus,
    description: 'Compatibilité : délègue aux commandes de démarrage, pause, annulation ou fin. Ne permet jamais de rouvrir un trajet terminé, annulé ou expiré.',
  })
  @IsEnum(TripStatus)
  @IsOptional()
  status?: TripStatus;

  @ApiProperty({
    required: false,
    description:
      "ID du véhicule à associer au trajet (doit appartenir au driver). Passer null pour retirer l'association.",
  })
  @IsString()
  @IsOptional()
  vehicleId?: string | null;
}

export class DriverEmergencyContactsDto {
  @ApiProperty({
    description:
      "IDs des contacts d'urgence du conducteur a notifier (1 a 5 contacts)",
    type: [String],
    minItems: 1,
    maxItems: 5,
  })
  @IsArray()
  @ArrayMinSize(1, {
    message: "Vous devez sélectionner au moins 1 contact d'urgence",
  })
  @ArrayMaxSize(5, {
    message: "Vous ne pouvez pas sélectionner plus de 5 contacts d'urgence",
  })
  @IsUUID(undefined, {
    each: true,
    message: 'Chaque ID de contact doit être un UUID valide',
  })
  emergencyContactIds: string[];
}

export class UpdateDriverLocationDto {
  @ApiProperty({ required: false, type: [LocationHistorySampleDto], maxItems: 10 })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true })
  @Type(() => LocationHistorySampleDto)
  samples?: LocationHistorySampleDto[];
  @ApiProperty({
    description: 'Coordonnées actuelles du conducteur [longitude, latitude]',
    example: [15.3136, -4.3276],
    minItems: 2,
    maxItems: 2,
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  coordinates: [number, number];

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

export class CreateRecurringTripDto {
  @ApiProperty({ required: false, enum: TripPaymentMode, isArray: true })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(3) @IsEnum(TripPaymentMode, { each: true })
  acceptedPaymentModes?: TripPaymentMode[];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  departureLocation: string;

  @ApiProperty({
    required: false,
    description:
      'Référence ou repère connu donné par le conducteur pour le départ',
    example: 'Devant la station, côté parking',
  })
  @IsString()
  @IsOptional()
  departureReference?: string;

  @ApiProperty({
    description: 'Coordonnées du point de départ [longitude, latitude]',
    example: [15.2663, -4.325],
    minItems: 2,
    maxItems: 2,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  departureCoordinates?: [number, number];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  arrivalLocation: string;

  @ApiProperty({
    required: false,
    description:
      "Référence ou repère connu donné par le conducteur pour l'arrivée",
    example: 'Entrée principale, près du rond-point',
  })
  @IsString()
  @IsOptional()
  arrivalReference?: string;

  @ApiProperty({
    description: "Coordonnées du point d'arrivée [longitude, latitude]",
    example: [15.3222, -4.4419],
    minItems: 2,
    maxItems: 2,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  arrivalCoordinates?: [number, number];

  @ApiProperty({
    description: 'Date de début du schéma récurrent (format YYYY-MM-DD)',
    example: '2026-03-30',
  })
  @IsDateString()
  @IsNotEmpty()
  startDate: string;

  @ApiProperty({
    required: false,
    description:
      'Date de fin optionnelle du schéma récurrent (format YYYY-MM-DD)',
    example: '2026-06-30',
  })
  @IsDateString()
  @IsOptional()
  endDate?: string;

  @ApiProperty({
    description: 'Heure de départ quotidienne (format HH:mm)',
    example: '07:30',
  })
  @Matches(/^([01]\d|2[0-3]):([0-5]\d)$/)
  @IsNotEmpty()
  departureTime: string;

  @ApiProperty({
    description: 'Jours de repetition ISO (1 = lundi, 7 = dimanche)',
    example: [1, 2, 3, 4, 5],
    type: [Number],
    minItems: 1,
    maxItems: 7,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  weekdays: number[];

  @ApiProperty({
    minimum: 1,
    description:
      'Nombre total de places disponibles. Maximum 2 pour une moto a 2 roues et 3 pour une moto a 3 roues.',
  })
  @IsNumber()
  @Min(1)
  @IsNotEmpty()
  totalSeats: number;

  @ApiProperty({
    minimum: 0,
    description:
      'Prix par place en francs congolais. Mettre 0 pour un trajet gratuit.',
    example: 0,
  })
  @IsNumber()
  @Min(0)
  pricePerSeat: number;

  @ApiProperty({
    required: false,
    default: false,
    description: 'Indique si le trajet récurrent est gratuit.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  isFree?: boolean;

  @ApiProperty({
    required: false,
    default: false,
    description:
      'Exige que chaque passager ait un KYC approuvé sur les occurrences générées.',
    example: false,
  })
  @IsBoolean()
  @IsOptional()
  requiresPassengerKyc?: boolean;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiProperty({
    description: 'ID du véhicule à associer au schéma récurrent',
  })
  @IsString()
  @IsNotEmpty()
  vehicleId: string;
}

export class UpdateRecurringTripStatusDto {
  @ApiProperty({ enum: RecurringTripTemplateStatus })
  @IsEnum(RecurringTripTemplateStatus)
  status: RecurringTripTemplateStatus;
}

export class SearchByPointsDto extends TripDiscoveryPageDto {
  @ApiProperty({
    required: false,
    description:
      "Mots-clés de recherche. Chaque mot est testé sur l'adresse de départ ou d'arrivée.",
    example: 'gombe aeroport',
  })
  @IsString()
  @IsOptional()
  keywords?: string;

  @ApiProperty({
    required: false,
    description:
      'Coordonnées du point de départ [longitude, latitude]. Peut être utilisé seul ou avec arrivalCoordinates.',
    example: [15.2663, -4.325],
    minItems: 2,
    maxItems: 2,
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @IsOptional()
  departureCoordinates?: [number, number];

  @ApiProperty({
    required: false,
    description:
      "Coordonnées du point d'arrivée [longitude, latitude]. Peut être utilisé seul ou avec departureCoordinates.",
    example: [15.3222, -4.4419],
    minItems: 2,
    maxItems: 2,
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2)
  @IsNumber({}, { each: true })
  @IsOptional()
  arrivalCoordinates?: [number, number];

  @ApiProperty({
    required: false,
    minimum: 1,
    description:
      'Rayon de recherche autour du point de départ en kilomètres (défaut: 50 km). Optionnel si departureCoordinates est fourni.',
    default: 50,
  })
  @IsNumber()
  @Min(1)
  @IsOptional()
  departureRadiusKm?: number;

  @ApiProperty({
    required: false,
    minimum: 1,
    description:
      "Rayon de recherche autour du point d'arrivée en kilomètres (défaut: 50 km). Optionnel si arrivalCoordinates est fourni.",
    default: 50,
  })
  @IsNumber()
  @Min(1)
  @IsOptional()
  arrivalRadiusKm?: number;

  @ApiProperty({ required: false })
  @IsDateString()
  @IsOptional()
  departureDate?: string;

  @ApiProperty({ required: false, minimum: 1 })
  @IsNumber()
  @Min(1)
  @IsOptional()
  minSeats?: number;

  @ApiProperty({ required: false, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  maxPrice?: number;
}
