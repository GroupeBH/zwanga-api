import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsUUID, ArrayMinSize, ArrayMaxSize, IsOptional, IsIn, IsInt, Min, Max } from 'class-validator';

export class NotificationInboxQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  offset?: number;

  @IsOptional()
  @IsIn(['all', 'critical'])
  scope?: 'all' | 'critical';
}

export class MarkNotificationsAsReadDto {
  @ApiProperty({
    description: 'IDs des notifications à marquer comme lues',
    type: [String],
  })
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayMinSize(1, { message: 'Au moins une notification doit être sélectionnée' })
  @IsUUID(undefined, { each: true, message: 'Chaque ID de notification doit être un UUID valide' })
  notificationIds: string[];
}

