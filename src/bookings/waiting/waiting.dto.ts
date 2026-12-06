import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RequestBookingStopDto {
  @ApiPropertyOptional({ maxLength: 160, description: 'Raison de l’arrêt, visible par le conducteur.' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  note?: string;
}

export class DeclineBookingStopDto {
  @ApiPropertyOptional({ maxLength: 240 })
  @IsOptional()
  @IsString()
  @MaxLength(240)
  reason?: string;
}
