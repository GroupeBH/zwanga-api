import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class DestinationCoordinatesDto {
  @ApiProperty({ example: -4.3276 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude: number;

  @ApiProperty({ example: 15.3136 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude: number;
}

export class PreviewBookingDestinationChangeDto {
  @ApiProperty({ maxLength: 180 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  destination: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  destinationReference?: string;

  @ApiProperty({ type: DestinationCoordinatesDto })
  @ValidateNested()
  @Type(() => DestinationCoordinatesDto)
  coordinates: DestinationCoordinatesDto;
}

export class RequestBookingDestinationChangeDto extends PreviewBookingDestinationChangeDto {
  @ApiProperty({ description: 'Prix passager en FC confirmé par le passager après consultation de l’estimation.' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99_999_999)
  confirmedPassengerAmount: number;
}

export class DecideBookingDestinationChangeDto {
  @ApiProperty()
  @IsBoolean()
  accept: boolean;

  @ApiPropertyOptional({ maxLength: 240 })
  @IsOptional()
  @IsString()
  @MaxLength(240)
  reason?: string;
}
