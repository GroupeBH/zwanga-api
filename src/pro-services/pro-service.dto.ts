import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CASE_STATES, DOCUMENT_OPTIONS, SERVICE_CODES } from './pro-service.types';
import type { CaseState, ServiceCode } from './pro-service.types';
import { DocumentPackSelectionDto } from './document-pack.dto';
import { DOCUMENT_PACK_CODES } from './document-pack.types';
import type { DocumentPackCode } from './document-pack.types';
import { DocumentContractAgreementDto, DocumentContractConfigDto, DocumentContractOfferDto, RawValue } from './document-contract.dto';
export class ApplicationDto {
  @IsOptional() @IsIn(DOCUMENT_PACK_CODES) documentVehicleType?: DocumentPackCode;
  @IsOptional() @ValidateNested() @Type(() => DocumentPackSelectionDto) documentPack?: DocumentPackSelectionDto;
  @IsString() @MinLength(3) @MaxLength(180) fullName: string;
  @IsString() @Matches(/^\+?[\d ()-]{8,20}$/) phone: string;
  @IsString() @MaxLength(180) vehicleDescription: string;
  @IsOptional() @IsString() @MaxLength(40) plate?: string;
  @IsArray()
  @ArrayMaxSize(DOCUMENT_OPTIONS.length)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  documents: string[];
  @IsString() @MaxLength(2000) description: string;
}
export class CreateServiceCaseDto {
  @IsIn([true]) contactConsent: boolean;
  @IsIn(SERVICE_CODES) serviceCode: ServiceCode;
  @IsUUID('4') submissionKey: string;
  @IsDefined()
  @ValidateNested()
  @Type(() => ApplicationDto)
  application: ApplicationDto;
}
export class ListServiceCasesDto {
  @IsOptional() @IsString() @MaxLength(180) search?: string;
  @IsOptional() @IsString() @MaxLength(120) documentCode?: string;
  // UTC bounds calculated from the calendar days selected in the admin.
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/T.*Z$/) from?: string;
  @IsOptional() @IsISO8601({ strict: true }) @Matches(/T.*Z$/) toExclusive?: string;
  @IsOptional() @IsIn(CASE_STATES) status?: CaseState;
  @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}
export class UpdateDocumentCaseDto {
  @IsIn([true]) contactConsent: boolean;
  @IsUUID('4') mutationId: string;
  @IsISO8601({ strict: true }) expectedUpdatedAt: string;
  @IsDefined()
  @ValidateNested()
  @Type(() => ApplicationDto)
  application: ApplicationDto;
}
export class InstallmentDto {
  @IsISO8601({ strict: true }) dueDate: string;
  @IsInt() @Min(1) @Max(1_000_000_000) amountMinor: number;
}
export class RetainedDocumentDto {
  @IsString() @MinLength(2) @MaxLength(60) code: string;
  @IsString() @MinLength(2) @MaxLength(160) label: string;
}
export class DocumentQuoteLineDto {
  @IsString() @IsIn(DOCUMENT_OPTIONS.map(([code]) => code)) code: string;
  @IsInt() @Min(0) @Max(1_000_000_000) amountMinor: number;
}
export class DocumentQuoteCostsDto {
  @IsArray() @ArrayMaxSize(DOCUMENT_OPTIONS.length)
  @ValidateNested({ each: true }) @Type(() => DocumentQuoteLineDto) documents: DocumentQuoteLineDto[];
  @IsInt() @Min(0) @Max(1_000_000_000) feesMinor: number;
}
export class QuoteServiceDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => DocumentContractOfferDto) contractOffer?: DocumentContractOfferDto;
  @IsOptional() @ValidateNested() @Type(() => DocumentQuoteCostsDto) costBreakdown?: DocumentQuoteCostsDto;
  @IsOptional() @IsString() @MinLength(10) @MaxLength(2000) repaymentInstructions?: string;
  @IsIn(['CDF', 'USD']) currency: 'CDF' | 'USD';
  @IsInt() @Min(1) @Max(1_000_000_000) totalMinor: number;
  @IsInt() @Min(0) @Max(1_000_000_000) depositMinor: number;
  @IsString() @MinLength(3) @MaxLength(200) providerName: string;
  @IsString() @MinLength(10) @MaxLength(3000) description: string;
  @IsISO8601({ strict: true }) validUntil: string;
  @IsArray()
  @ArrayMaxSize(52)
  @ValidateNested({ each: true })
  @Type(() => InstallmentDto)
  installments: InstallmentDto[];
  @IsArray()
  @ArrayMaxSize(DOCUMENT_OPTIONS.length)
  @ValidateNested({ each: true })
  @Type(() => RetainedDocumentDto)
  retainedDocuments: RetainedDocumentDto[];
}
export class AcceptServiceQuoteDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => DocumentContractAgreementDto) agreement?: DocumentContractAgreementDto;
  @IsInt() @Min(1) quoteVersion: number;
  @RawValue() @IsIn([true]) consent: boolean;
}
export class CaseStatusDto {
  @IsIn(CASE_STATES) status: CaseState;
  @IsString() @MaxLength(2000) message: string;
}
export class ServiceLedgerDto {
  @IsIn(['deposit', 'funding', 'repayment']) kind:
    'deposit' | 'funding' | 'repayment';
  @IsInt() @Min(1) @Max(1_000_000_000) amountMinor: number;
  @IsString() @MinLength(6) @MaxLength(160) reference: string;
  @IsString() @MinLength(10) @MaxLength(2000) evidence: string;
}
export class CustodyDto {
  @IsIn(['receive', 'return']) action: 'receive' | 'return';
  @IsString() @MinLength(3) @MaxLength(300) receipt: string;
  @IsOptional() @IsString() @MaxLength(160) storageLocation?: string;
}
export class OfferingUpdateDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => DocumentContractConfigDto) documentContract?: DocumentContractConfigDto;
  @IsIn(['open', 'coming_soon', 'paused']) availability:
    'open' | 'coming_soon' | 'paused';
  @RawValue() @IsBoolean() legalValidated: boolean;
  @IsString() @MaxLength(80) termsVersion: string;
  @IsString() @MaxLength(20000) termsText: string;
  @IsString() @MaxLength(300) validationReference: string;
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  custodyCodes: string[];
}
export class LinkServiceOwnerDto {
  @IsUUID('4') ownerId: string;
  @IsString() @MinLength(10) @MaxLength(2000) evidence: string;
}
