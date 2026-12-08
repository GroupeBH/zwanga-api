import { Type } from 'class-transformer';
import { IsInt, IsNumber, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';

export class FieldPerformanceQuery {
  @IsOptional() @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/) period?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10000) page = 1;
}

export class AwardFieldBonusDto {
  @Matches(/^20\d{2}-(0[1-9]|1[0-2])$/) period: string;
  @IsUUID() userId: string;
  @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(999999999999.99) amountTokens: number;
  @IsString() @Length(10, 500) note: string;
}
