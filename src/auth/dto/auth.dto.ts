import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { UserGender, UserRole } from '../../users/entities/user.entity';
import { SELF_SERVICE_USER_ROLES } from '../../users/user-role.policy';
import { strictDriverBoolean } from '../../users/driver-boolean.transform';
import { CreateVehicleDto } from '../../vehicles/dto/vehicle.dto';
import { RegistrationCompatibilityDto } from './registration-compatibility.dto';
import { normalizeLegalName } from '../../users/legal-identity.util';
import { IsPlausibleProfileName } from '../../users/profile-name/profile-name.policy';
import { loginPhone } from '../login-phone';

const toTrimmedString = ({ value }: TransformFnParams): unknown => {
  if (value === undefined || value === null) {
    return value;
  }

  return String(value).trim();
};

const toNormalizedLegalName = ({ value }: TransformFnParams): unknown => {
  if (value === undefined || value === null) {
    return value;
  }

  return typeof value === 'string' ? normalizeLegalName(value) : value;
};

export class RegisterDto extends RegistrationCompatibilityDto {
  @ApiProperty({
    required: false,
    example: 'ZW7K9M2P4Q',
    description:
      'Code du parrain, applicable uniquement à la création du compte',
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MaxLength(16)
  @Matches(/^[A-Za-z0-9]+$/)
  referralCode?: string;

  @ApiProperty({ example: '+243900000000' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  phone: string;

  @ApiProperty({ example: '1234', description: 'PIN a 4 chiffres' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, {
    message: 'Le code PIN doit contenir exactement 4 chiffres.',
  })
  pin: string;

  @ApiProperty({
    required: false,
    example: true,
    description: 'Indique si utilisateur est conducteur',
  })
  @IsBoolean()
  @IsOptional()
  @Transform(strictDriverBoolean)
  isDriver?: boolean;

  @ApiProperty({ example: 'John' })
  @IsPlausibleProfileName()
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  @ApiProperty({ example: 'Doe' })
  @IsPlausibleProfileName()
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName: string;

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

  @ApiProperty({
    enum: SELF_SERVICE_USER_ROLES,
    example: UserRole.DRIVER,
    description: 'Role public autorise: driver ou passenger',
  })
  @IsIn(SELF_SERVICE_USER_ROLES)
  @IsNotEmpty()
  role: UserRole;

  @ApiProperty({
    required: false,
    type: () => CreateVehicleDto,
    description: 'Infos vehicule (conducteurs uniquement)',
  })
  @ValidateNested()
  @IsOptional()
  @Type(() => CreateVehicleDto)
  vehicle?: CreateVehicleDto;
}

export class LoginDto {
  @ApiProperty({ example: '0831919710' })
  @Transform(({ obj, key }: TransformFnParams) => loginPhone(obj[key]))
  @IsString()
  @IsNotEmpty()
  phone: string;

  @ApiProperty({
    example: '1234',
    description: 'PIN a 4 chiffres',
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, {
    message: 'Le code PIN doit contenir exactement 4 chiffres.',
  })
  pin: string;
}

export class PinResetRequestDto {
  @ApiProperty({
    example: '+243831919710',
    description: 'Numero de telephone du compte',
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  phone: string;
}

export class PinResetVerifyOtpDto extends PinResetRequestDto {
  @ApiProperty({ example: '123456', description: 'Code OTP recu par SMS' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4,8}$/, {
    message: 'Le code OTP doit contenir entre 4 et 8 chiffres.',
  })
  otp: string;
}

export class PinResetConfirmDto {
  @ApiProperty({
    description: 'Jeton de reinitialisation a usage unique obtenu apres OTP',
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  resetToken: string;

  @ApiProperty({ example: '5678', description: 'Nouveau PIN a 4 chiffres' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, {
    message: 'Le nouveau code PIN doit contenir exactement 4 chiffres.',
  })
  newPin: string;
}

export class AdminLoginDto {
  @ApiProperty({ example: '+243900000000' })
  @Transform(({ obj, key }: TransformFnParams) => loginPhone(obj[key]))
  @IsString()
  @IsNotEmpty()
  phone: string;

  @ApiProperty({
    required: false,
    example: 'Temporaire-2026!',
    description:
      'Mot de passe administrateur. Les anciens PIN admin de 4 chiffres restent acceptés à la connexion.',
  })
  @Transform(toTrimmedString)
  @ValidateIf((o) => !o.pin)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(128)
  password?: string;

  @ApiProperty({
    required: false,
    example: '1234',
    description: 'Compatibilité temporaire avec les anciens PIN admin.',
  })
  @Transform(toTrimmedString)
  @ValidateIf((o) => !o.password)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(4)
  @Matches(/^\d{4}$/, {
    message: 'Le code PIN doit contenir exactement 4 chiffres.',
  })
  pin?: string;
}

export class AdminChangePasswordDto {
  @ApiProperty({ example: 'Temporaire-2026!' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(128)
  currentPassword: string;

  @ApiProperty({ example: 'NouveauMotDePasse-2026!' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  newPassword: string;
}

export class AdminBootstrapSendOtpDto {
  @ApiProperty({ example: '+243831919710' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  phone: string;
}

export class AdminBootstrapConfirmDto extends AdminBootstrapSendOtpDto {
  @ApiProperty({ example: '123456' })
  @Transform(toTrimmedString)
  @IsString()
  @IsNotEmpty()
  otp: string;

  @ApiProperty({ required: false, example: 'Buania' })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MaxLength(100)
  firstName?: string;

  @ApiProperty({ required: false, example: 'Superadmin' })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MaxLength(100)
  lastName?: string;

  @ApiProperty({
    required: false,
    example: 'MotDePasseTemporaire-2026!',
    description:
      'Mot de passe temporaire. Si absent, ADMIN_BOOTSTRAP_DEFAULT_PASSWORD est utilisé côté serveur.',
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MinLength(8)
  @MaxLength(128)
  password?: string;
}

export class RefreshTokenDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  refreshToken: string;

  @ApiProperty({ required: false, description: 'UUID stable pour reprendre le même renouvellement après une réponse perdue.' })
  @IsOptional()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  requestId?: string;
}

export class GoogleMobileAuthDto extends RegistrationCompatibilityDto {
  @ApiProperty({ required: false, example: 'ZW7K9M2P4Q' })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MaxLength(16)
  @Matches(/^[A-Za-z0-9]+$/)
  referralCode?: string;

  @ApiProperty({
    description: 'Google ID token obtenu cote mobile (Expo / React Native)',
  })
  @IsString()
  @IsNotEmpty()
  idToken: string;

  @ApiProperty({
    description: 'Numéro de téléphone requis au premier login Google',
    example: '+243900000000',
    required: false,
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiProperty({
    description: 'Prénom(s) légaux confirmés pendant la première inscription',
    required: false,
  })
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  firstName?: string;

  @ApiProperty({
    description:
      'Nom légal confirmé pendant la première inscription (post-nom facultatif)',
    required: false,
  })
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
    description: 'Sexe choisi lors de la première inscription Google',
  })
  @IsEnum(UserGender)
  @IsOptional()
  gender?: UserGender | null;

  @ApiProperty({
    enum: SELF_SERVICE_USER_ROLES,
    example: UserRole.PASSENGER,
    required: false,
    description: 'Rôle choisi pendant la première inscription Google',
  })
  @IsIn(SELF_SERVICE_USER_ROLES)
  @IsOptional()
  role?: UserRole;

  @ApiProperty({
    required: false,
    example: false,
    description: 'Indique si utilisateur est conducteur',
  })
  @IsBoolean()
  @IsOptional()
  @Transform(strictDriverBoolean)
  isDriver?: boolean;

  @ApiProperty({
    required: false,
    type: () => CreateVehicleDto,
    description:
      'Infos véhicule pour la première inscription Google conducteur',
  })
  @ValidateNested()
  @IsOptional()
  @Type(() => CreateVehicleDto)
  vehicle?: CreateVehicleDto;
}

export class AppleMobileAuthDto extends RegistrationCompatibilityDto {
  @ApiProperty({ required: false, example: 'ZW7K9M2P4Q' })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  @MaxLength(16)
  @Matches(/^[A-Za-z0-9]+$/)
  referralCode?: string;

  @ApiProperty({
    description: 'Apple identity token obtenu cote mobile (Sign in with Apple)',
  })
  @IsString()
  @IsNotEmpty()
  idToken: string;

  @ApiProperty({
    description: 'Nonce envoyé à Apple au moment de la demande, si utilisé',
    required: false,
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  nonce?: string;

  @ApiProperty({
    description: 'Numéro de téléphone requis au premier login Apple',
    example: '+243900000000',
    required: false,
  })
  @Transform(toTrimmedString)
  @IsString()
  @IsOptional()
  phone?: string;

  @ApiProperty({
    description:
      'Prénom fourni par Apple uniquement lors de la première autorisation',
    required: false,
  })
  @Transform(toNormalizedLegalName)
  @IsString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  firstName?: string;

  @ApiProperty({
    description:
      'Nom fourni par Apple uniquement lors de la première autorisation',
    required: false,
  })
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
    description: 'Sexe choisi lors de la première inscription Apple',
  })
  @IsEnum(UserGender)
  @IsOptional()
  gender?: UserGender | null;

  @ApiProperty({
    enum: SELF_SERVICE_USER_ROLES,
    example: UserRole.PASSENGER,
    required: false,
    description: 'Rôle choisi pendant la première inscription Apple',
  })
  @IsIn(SELF_SERVICE_USER_ROLES)
  @IsOptional()
  role?: UserRole;

  @ApiProperty({
    required: false,
    example: false,
    description: 'Indique si utilisateur est conducteur',
  })
  @IsBoolean()
  @IsOptional()
  @Transform(strictDriverBoolean)
  isDriver?: boolean;

  @ApiProperty({
    required: false,
    type: () => CreateVehicleDto,
    description: 'Infos véhicule pour la première inscription Apple conducteur',
  })
  @ValidateNested()
  @IsOptional()
  @Type(() => CreateVehicleDto)
  vehicle?: CreateVehicleDto;
}

export class OAuthExchangeDto {
  @ApiProperty({
    description: 'Code de connexion à usage unique, valable 60 secondes',
    minLength: 64,
    maxLength: 64,
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^[a-f0-9]{64}$/, { message: 'Code de connexion invalide.' })
  code: string;
}

export class AuthResponseDto {
  @ApiProperty()
  accessToken: string;

  @ApiProperty()
  refreshToken: string;

  @ApiProperty({ required: false })
  passwordChangeRequired?: boolean;
}
