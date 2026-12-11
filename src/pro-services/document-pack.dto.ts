import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { DOCUMENT_PACK_CODES } from './document-pack.types';
import type { DocumentPackCode } from './document-pack.types';

export class DocumentPackSelectionDto {
  @IsIn(DOCUMENT_PACK_CODES) code: DocumentPackCode;
  @IsInt() @Min(1) @Max(1_000_000) version: number;
}
class PackLineDto {
  @IsString() @MaxLength(60) code: string;
  @IsString() @MinLength(2) @MaxLength(100) label: string;
  @IsInt() @Min(0) @Max(1_000_000_000) amountMinor: number;
  @IsIn(['USD', 'CDF']) currency: 'USD' | 'CDF';
  @IsBoolean() annual: boolean;
  @IsString() @MaxLength(300) note: string;
}
class PackDto {
  @IsIn(DOCUMENT_PACK_CODES) code: DocumentPackCode;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsBoolean() enabled: boolean;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => PackLineDto) lines: PackLineDto[];
}
class PackConfigDto {
  @IsInt() @Min(1) @Max(1_000_000) version: number;
  @IsInt() @Min(100) @Max(100_000_000) exchangeRateMinor: number;
  @IsInt() @Min(0) @Max(10000) dossierRateBps: number;
  @IsInt() @Min(0) @Max(10000) creditRateBps: number;
  @IsInt() @Min(0) @Max(10000) taxRateBps: number;
  @IsArray() @ArrayMinSize(4) @ArrayMaxSize(4) @ValidateNested({ each: true }) @Type(() => PackDto) packs: PackDto[];
}
export class UpdateDocumentPacksDto {
  @IsInt() @Min(1) @Max(1_000_000) expectedVersion: number;
  @IsDefined() @ValidateNested() @Type(() => PackConfigDto) config: PackConfigDto;
}
