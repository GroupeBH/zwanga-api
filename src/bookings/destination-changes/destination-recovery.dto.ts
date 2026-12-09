import { Type } from 'class-transformer';
import { Equals, IsDateString, IsDefined, IsIn, IsNumber, IsOptional, IsUUID, Min, ValidateIf, ValidateNested } from 'class-validator';
import { DestinationCoordinatesDto } from './destination-change.dto';
import type { RecoveryMode } from './destination-recovery.policy';

export class DestinationRecoveryDto {
  @IsUUID() changeId: string;
  @IsIn(['driver_stop', 'passenger_exit']) mode: RecoveryMode;
  @IsDefined() @ValidateNested() @Type(() => DestinationCoordinatesDto) coordinates: DestinationCoordinatesDto;
  @IsDateString() observedAt: string;
  @ValidateIf(o => o.mode === 'passenger_exit') @Equals(true) safelyExited?: boolean;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) confirmedPassengerAmount?: number;
}
