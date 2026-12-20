import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MarketingFilterDto } from './marketing-filter';

export class PeriodDto {
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  from?: string;
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsISO8601({ strict: true })
  to?: string;
}
export class OverviewDto extends PeriodDto {
  @IsOptional() @IsIn(['driver', 'passenger']) role?: 'driver' | 'passenger';
  @IsOptional() @IsIn(['day', 'week', 'month']) interval?:
    'day' | 'week' | 'month';
}
export class ExportDto extends OverviewDto {
  @IsIn(['xls', 'pdf']) format: 'xls' | 'pdf';
}
export const TRIP_INTERVALS = ['hour', 'day', 'week', 'month'] as const;
export type TripInterval = (typeof TRIP_INTERVALS)[number];
export class TripsDto extends PeriodDto {
  @IsOptional() @IsIn(TRIP_INTERVALS) interval?: TripInterval;
}
export class TripsExportDto extends TripsDto {
  @IsIn(['xls', 'pdf']) format: 'xls' | 'pdf';
}
/** Par heure jusqu'à deux jours, sinon par jour. L'heure reste limitée à une semaine (168 points). */
export function tripInterval(days: number, interval?: TripInterval) {
  const chosen = interval ?? (days <= 2 ? 'hour' : 'day');
  if (chosen === 'hour' && days > 7)
    throw new BadRequestException(
      'Le découpage par heure couvre sept jours au plus.',
    );
  return chosen;
}
export class AudienceDto extends MarketingFilterDto {
  @IsOptional() @IsIn(['driver', 'passenger']) role?: 'driver' | 'passenger';
}
export class PageDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 25;
}
export class RevisionDto {
  @IsInt() @Min(1) @Max(2147483647) revision: number;
}
export class BudgetDto extends RevisionDto {
  @IsInt() @Min(0) @Max(1000000000) dailyCredits: number;
}
export class PromotionDto {
  @IsUUID('4') requestId: string;
  @Matches(/^[A-Z0-9][A-Z0-9_-]{2,31}$/) code: string;
  @IsString() @Matches(/\S/) @MaxLength(100) title: string;
  @IsInt() @Min(1) @Max(100) discountPercent: number;
  @IsInt() @Min(1) @Max(10000000) maxUses: number;
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d\d:\d\d)$/)
  startsAt: string;
  @IsISO8601({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d\d:\d\d)$/)
  endsAt: string;
}
export class ReviewDto extends RevisionDto {
  @IsIn(['approved', 'rejected']) decision: 'approved' | 'rejected';
  @IsString() @Matches(/\S/) @MaxLength(250) reason: string;
}

export function period(q: PeriodDto, now = new Date()) {
  const day = 86400000;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const today = iso(now.getTime() + 3600000);
  const to = q.to ?? today;
  const end = Date.parse(to);
  const start = q.from ? Date.parse(q.from) : end - 29 * day;
  const days = (end - start) / day + 1;
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 366 ||
    to > today ||
    start < Date.UTC(2000, 0, 1)
  )
    throw new BadRequestException(
      'Période invalide. Choisissez de 1 à 366 jours jusqu’à aujourd’hui.',
    );
  return {
    from: iso(start),
    to,
    days,
    previousFrom: iso(start - days * day),
    previousTo: iso(start - day),
    timeZone: 'Africa/Kinshasa',
  };
}
