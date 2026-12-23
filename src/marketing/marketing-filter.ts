import { IsIn, IsOptional, IsUUID } from 'class-validator';

export const MARKETING_SEGMENTS = [
  'all',
  'new_passengers_without_trip',
  'verified_drivers_without_publication',
  'inactive_drivers',
  'one_booking',
  'pro_expiring',
  'referred_without_trip',
] as const;

export class MarketingFilterDto {
  @IsOptional()
  @IsIn(MARKETING_SEGMENTS)
  segment?: (typeof MARKETING_SEGMENTS)[number];
  @IsOptional()
  @IsUUID()
  zoneId?: string;
}
