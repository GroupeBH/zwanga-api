import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDefined, IsIn, IsInt, IsISO8601,
  IsObject, IsOptional, IsUUID, IsString, Length, Matches, Max, Min, ValidateNested,
} from 'class-validator';

// With implicit conversion enabled Boolean('false') is true. Require the actual JSON boolean.
export const RawValue = () => Transform(({ obj, key }) => obj[key], { toClassOnly: true });

/** Opt-in, tied to a legally reviewed version of the offering. Rates are in basis points. */
export class DocumentContractConfigDto {
  @IsString() @Length(6, 240) office: string;
  @IsString() @Length(3, 80) rccm: string;
  @IsString() @Length(3, 80) nationalId: string;
  @IsString() @Length(3, 80) taxId: string;
  @IsString() @Length(3, 160) representative: string;
  @IsString() @Length(2, 100) capacity: string;
  @RawValue() @IsInt() @Min(0) @Max(10000) dossierRateBps: number;
  @RawValue() @IsInt() @Min(0) @Max(10000) creditRateBps: number;
  @RawValue() @IsInt() @Min(0) @Max(10000) taxRateBps: number;
}

export class DocumentContractOfferDto {
  @IsString() @Length(1, 80) termsVersion: string;
  @IsISO8601({ strict: true }) expectedUpdatedAt: string;
  @IsString() @Length(2, 100) city: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ArrayUnique()
  @IsString({ each: true }) @Length(3, 180, { each: true }) requiredPieces: string[];
}

export class DocumentContractProfileDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) birthDate: string;
  @IsString() @Length(2, 100) birthPlace: string;
  @IsString() @Length(6, 240) address: string;
  @IsString() @Length(2, 60) identityType: string;
  // No longer collected by the app: the identity is checked on the originals at the appointment.
  // Still accepted from older clients, and then written in the contract as before.
  @IsOptional() @IsString() @Length(3, 80) identityNumber?: string;
  @Matches(/^\+?\d{8,15}$/) mobileMoney: string;
  @IsString() @Length(3, 180) vehicle: string;
  @IsString() @Length(4, 60) chassis: string;
  @IsString() @Length(2, 40) plate: string;
  @IsIn(['privé', 'taxi', 'taxi-bus', 'moto-taxi']) usage: string;
  @IsIn(['français', 'lingala']) language: string;
}

export class PreviewDocumentContractDto {
  @IsInt() @Min(1) quoteVersion: number;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => DocumentContractProfileDto)
  profile: DocumentContractProfileDto;
}

export class DocumentContractAgreementDto {
  @IsDefined() @IsObject() @ValidateNested() @Type(() => DocumentContractProfileDto)
  profile: DocumentContractProfileDto;
  @Matches(/^[a-f0-9]{64}$/) digest: string;
  @RawValue() @IsIn([true]) informationConfirmed: boolean;
  @RawValue() @IsIn([true]) mandateReviewed: boolean;
}

export class VerifyDocumentSignaturesDto {
  @IsOptional() @IsUUID('4') slotId?: string;
  @IsOptional() @RawValue() @IsIn([true]) piecesChecked?: boolean;
  @IsInt() @Min(1) quoteVersion: number;
  @Matches(/^[a-f0-9]{64}$/) digest: string;
  @RawValue() @IsIn([true]) signaturesChecked: boolean;
  @RawValue() @IsIn([true]) identityChecked: boolean;
  @IsString() @Length(6, 120) archiveReference: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) signedOn: string;
}
