import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class FieldReferralTripsQuery {
  @Type(() => Number) @IsInt() @Min(1) @Max(10000) page = 1;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
}

export class FieldReferralsQuery extends FieldReferralTripsQuery {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  /** drivers : conducteurs confirmés ; progress : parcours conducteur commencé mais pas terminé. */
  @IsOptional()
  @IsIn(['all', 'drivers', 'progress'])
  filter?: 'all' | 'drivers' | 'progress';
}
