import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
} from 'class-validator';
import { DOCUMENT_OPTIONS } from './pro-service.types';
import { DOCUMENT_PACK_CODES } from './document-pack.types';
import type { DocumentPackCode } from './document-pack.types';

export class DocumentPricesQueryDto {
  @IsOptional()
  @IsIn(DOCUMENT_PACK_CODES)
  vehicleType?: DocumentPackCode;
}
export class EstimateDocumentsDto extends DocumentPricesQueryDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(DOCUMENT_OPTIONS.length)
  @ArrayUnique()
  @IsIn(DOCUMENT_OPTIONS.map(([code]) => code), { each: true })
  documents: string[];
}
