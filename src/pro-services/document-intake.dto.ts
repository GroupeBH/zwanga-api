import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDefined, IsIn, IsInt,
  IsISO8601, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested,
} from 'class-validator';
import { DocumentContractConfigDto, DocumentContractProfileDto, RawValue } from './document-contract.dto';
import { ApplicationDto } from './pro-service.dto';
import { DOCUMENT_PACK_CODES, type DocumentPackCode } from './document-pack.types';
import { DOCUMENT_OPTIONS } from './pro-service.types';

class PublishedDocumentDto {
  @IsIn(DOCUMENT_OPTIONS.map(([code]) => code)) code: string;
  @IsIn(DOCUMENT_PACK_CODES) vehicle: DocumentPackCode;
  // Missing amount explicitly selects the reviewed catalogue revision.
  @IsOptional() @RawValue() @IsInt() @Min(1) @Max(1_000_000_000) priceMinor?: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @ArrayUnique()
  @IsString({ each: true }) @Length(3, 150, { each: true }) pieces: string[];
}

export class IntakePublicationDto {
  @IsString() @Length(0,80) previousVersion: string;
  @IsString() @Length(1,80) version: string;
  @IsString() @Length(50,20000) text: string;
  @IsString() @Length(3,300) validationReference: string;
  @RawValue() @IsIn([true]) legalValidated: boolean;
  @RawValue() @IsBoolean() enabled: boolean;
  @RawValue() @IsInt() @Min(1) catalogueVersion: number;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => DocumentContractConfigDto) config: DocumentContractConfigDto;
  @IsString() @Length(2,100) city: string;
  @IsString() @Length(10,2000) repaymentInstructions: string;
  @RawValue() @IsInt() @Min(1) @Max(27) validityDays: number;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(52) @ValidateNested({ each: true }) @Type(() => PublishedDocumentDto)
  documents: PublishedDocumentDto[];
}
export class IntakeRevisionDto {
  @IsUUID() id: string;
  @IsISO8601({ strict: true }) expectedUpdatedAt: string;
  @IsIn(['full','add_documents','renewal']) mode: 'full' | 'add_documents' | 'renewal';
}
export class IntakePreviewDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => IntakeRevisionDto) revision?: IntakeRevisionDto;
  @IsString() @Length(1,80) version: string;
  @IsUUID('4') submissionKey: string;
  @RawValue() @IsIn([true]) contactConsent: boolean;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => ApplicationDto) application: ApplicationDto;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => DocumentContractProfileDto) profile: DocumentContractProfileDto;
}
export class SignedIntakeDto extends IntakePreviewDto {
  @Matches(/^[a-f0-9]{64}$/) digest: string;
  @IsString() @Length(3,180) signedName: string;
  @IsIn(['Lu et approuvé']) mention: string;
  @RawValue() @IsIn([true]) informationConfirmed: boolean;
  @RawValue() @IsIn([true]) mandateReviewed: boolean;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) labels: string[];
}
export class SlotDto {
  @Matches(/^[a-f0-9]{64}$/) digest: string;
  @IsString() @Length(0,36) previousId: string;
  @IsOptional() @IsIn(['confirmed', 'proposed', 'reschedule'])
  previousState?: 'confirmed' | 'proposed' | 'reschedule';
  @IsISO8601({ strict: true }) startsAt: string;
  @IsString() @Length(5,240) address: string;
}
export class SlotResponseDto {
  @IsUUID('4') slotId: string;
  @IsIn(['confirmed', 'reschedule']) answer: 'confirmed' | 'reschedule';
}
