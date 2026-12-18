import {
  IsBoolean,
  IsOptional,
  IsString,
  IsNotEmpty,
  IsEnum,
  IsIn,
  MinLength,
  MaxLength,
  Matches,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { UserGender, UserRole } from '../entities/user.entity';
import { SELF_SERVICE_USER_ROLES } from '../user-role.policy';
import { VehicleType } from '../../vehicles/entities/vehicle.entity';
import { normalizeLegalName } from '../legal-identity.util';
import { DriverCategory } from '../driver-category';

const toNormalizedLegalName = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null) {
    return value;
  }

  return typeof value === 'string' ? normalizeLegalName(value) : value;
};

export enum PhoneVerificationContext {
  REGISTRATION = 'registration',
  LOGIN = 'login',
  UPDATE = 'update',
}

export class UpdateProfileDto {
  @ApiProperty({ required: false, enum: DriverCategory, nullable: true })
  @IsOptional()
  @IsEnum(DriverCategory)
  driverCategory?: DriverCategory | null;

  @ApiProperty({ required: false })
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  firstName?: string;

  @ApiProperty({ required: false })
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  lastName?: string;

  @ApiProperty({
    enum: UserGender,
    enumName: 'UserGender',
    example: UserGender.FEMALE,
    required: false,
    nullable: true,
    description: "Sexe choisi par l'utilisateur",
  })
  @IsEnum(UserGender)
  @IsOptional()
  gender?: UserGender | null;

  @ApiProperty({ required: false, description: 'Compatibilité : seul le numéro actuel est accepté. Contactez le support pour changer de numéro.' })
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiProperty({ required: false })
  @IsString()
  @IsOptional()
  profilePicture?: string;

  @ApiProperty({
    required: false,
    description: 'Indique si l’utilisateur souhaite devenir conducteur',
    enum: SELF_SERVICE_USER_ROLES,
  })
  @IsIn(SELF_SERVICE_USER_ROLES)
  @IsOptional()
  role?: UserRole;
}

export class UploadKycDto {
  @ApiProperty({
    required: false,
    description: 'Numéro de document ou référence',
  })
  @IsString()
  @IsOptional()
  documentNumber?: string;
}

export class CreateDiditKycSessionDto {
  @ApiProperty({
    required: false,
    description:
      "URL de retour mobile/web appelée après la session Didit. Les schémas d'application mobile sont acceptés.",
    example: 'zwanga://kyc/didit-return',
  })
  @IsString()
  @IsOptional()
  @MaxLength(2048)
  callbackUrl?: string;

  @ApiProperty({
    required: false,
    description: 'Langue préférée pour la session Didit',
    example: 'fr',
  })
  @IsString()
  @IsOptional()
  @MaxLength(10)
  language?: string;

  @ApiProperty({
    required: false,
    description: "Ecran ou contexte d'origine cote application",
    example: 'profile',
  })
  @IsString()
  @IsOptional()
  @MaxLength(80)
  source?: string;
}

export class SyncDiditKycSessionDto {
  @ApiProperty({
    required: false,
    description:
      "Identifiant de session Didit retourné par le callback. S'il est absent, la dernière session Didit de l'utilisateur est utilisée.",
  })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  sessionId?: string;

  @ApiProperty({
    required: false,
    description:
      "Statut reçu côté app, accepté pour compatibilité mais ignoré pour la décision KYC. Seule la décision vérifiée côté serveur est utilisée.",
  })
  @IsString()
  @IsOptional()
  @MaxLength(80)
  status?: string;
}

export class SendPhoneVerificationOtpDto {
  @ApiProperty({
    description: 'Numéro de téléphone à vérifier',
    example: '+243900000000',
  })
  @IsString()
  @IsNotEmpty()
  phone: string;

  @ApiProperty({
    description:
      'Contexte de la vérification : registration (inscription), login (connexion), ou update (mise à jour)',
    enum: PhoneVerificationContext,
    enumName: 'PhoneVerificationContext',
    example: 'login',
  })
  @Transform(({ value }) => {
    if (value === null || value === undefined) {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.toLowerCase().trim();
      // Check if the normalized value is a valid enum value
      if (
        Object.values(PhoneVerificationContext).includes(
          normalized as PhoneVerificationContext,
        )
      ) {
        return normalized;
      }
    }
    return value;
  })
  @IsNotEmpty({ message: 'context should not be empty' })
  @IsEnum(PhoneVerificationContext, {
    message:
      "Le contexte de vérification est invalide. Choisissez l’inscription, la connexion ou la mise à jour.",
  })
  context: PhoneVerificationContext;
}

export class PublicUserInfoDto {
  @ApiProperty({ required: false, enum: DriverCategory, nullable: true, description: 'Activité déclarée, sans certification professionnelle' })
  driverCategory?: DriverCategory | null;

  @ApiProperty({ description: "ID de l'utilisateur" })
  id: string;

  @ApiProperty({ description: 'Prénom' })
  firstName: string;

  @ApiProperty({ description: 'Nom' })
  lastName: string;

  @ApiProperty({ description: 'Photo de profil', nullable: true })
  profilePicture: string | null;

  @ApiProperty({ description: "Rôle de l'utilisateur", enum: UserRole })
  role: UserRole;

  @ApiProperty({ description: "Indique si l'utilisateur est conducteur" })
  isDriver: boolean;

  @ApiProperty({
    description: 'Indique si le conducteur a un abonnement premium actif',
  })
  isPremium: boolean;

  @ApiProperty({ description: 'Indique si le badge premium doit être affiché' })
  premiumBadge: boolean;

  @ApiProperty({ description: "Statut de l'utilisateur" })
  status: string;

  @ApiProperty({ description: "Indique si l'email est vérifié" })
  isEmailVerified: boolean;

  @ApiProperty({ description: 'Indique si le téléphone est vérifié' })
  isPhoneVerified: boolean;

  @ApiProperty({ description: 'Date de création du compte' })
  createdAt: Date;

  @ApiProperty({ description: "Note moyenne de l'utilisateur", nullable: true })
  averageRating: number | null;

  @ApiProperty({ description: 'Nombre total de notes reçues' })
  totalRatings: number;

  @ApiProperty({ description: "Statistiques de l'utilisateur" })
  stats: {
    tripsAsDriver: number;
    completedTripsAsDriver: number;
    bookingsAsPassenger: number;
    bookingsAsDriver: number;
    vehiclesCount: number;
  };

  @ApiProperty({
    description: 'Véhicules du conducteur (si driver)',
    nullable: true,
    type: 'array',
  })
  vehicles?: Array<{
    id: string;
    type: VehicleType;
    brand: string;
    model: string;
    color: string;
    licensePlate: string;
    photoUrl: string | null;
  }>;
}

export class ChangePinDto {
  @ApiProperty({
    example: '123456',
    description: 'OTP reçu pour la modification du PIN (6 chiffres)',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{6}$/, {
    message: 'Le code de modification doit contenir exactement 6 chiffres.',
  })
  otp: string;

  @ApiProperty({
    example: '1234',
    description: 'Ancien PIN (4 chiffres)',
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, {
    message: 'L’ancien code PIN doit contenir exactement 4 chiffres.',
  })
  oldPin: string;

  @ApiProperty({ example: '5678', description: 'Nouveau PIN (4 chiffres)' })
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, { message: "Le nouveau code PIN doit contenir exactement 4 chiffres." })
  newPin: string;
}

export class VerifyPhoneOtpDto {
  @ApiProperty({
    description: 'Numéro de téléphone à vérifier',
    example: '+243900000000',
  })
  @IsString()
  @IsNotEmpty()
  phone: string;

  @ApiProperty({
    description: 'Code OTP reçu par SMS',
    example: '123456',
  })
  @IsString()
  @IsNotEmpty()
  otp: string;
}
