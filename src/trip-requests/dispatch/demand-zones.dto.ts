import { Type } from 'class-transformer';
import { IsNumber, Max, Min, ValidateIf } from 'class-validator';

/** Optional map position; without it the driver's last known position is used. */
export class DemandZonesQueryDto {
  @ValidateIf((v: DemandZonesQueryDto) => v.latitude !== undefined || v.longitude !== undefined)
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @ValidateIf((v: DemandZonesQueryDto) => v.latitude !== undefined || v.longitude !== undefined)
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number;
}
