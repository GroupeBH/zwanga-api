import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsUUID, Max, Min, ValidateIf } from 'class-validator';

export class DriverPositionDto {
  @IsNumber() @Min(-90) @Max(90) latitude: number;
  @IsNumber() @Min(-180) @Max(180) longitude: number;
  @IsNumber() @Min(0) @Max(250) accuracy: number;
  @IsISO8601() recordedAt: string;
}

export class DriverPresenceDto {
  @IsOptional() @IsUUID() leaseId?: string;
  // A string such as "false" must not be coerced into an online request.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.available, {
    toClassOnly: true,
  })
  @IsBoolean() available: boolean;
  @ValidateIf((v: DriverPresenceDto) => v.available) @IsUUID() vehicleId?: string;
  @ValidateIf((v: DriverPresenceDto) => v.available) @IsInt() @Min(1) @Max(20) seats?: number;
  @ValidateIf((v: DriverPresenceDto) => v.available) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @ValidateIf((v: DriverPresenceDto) => v.available) @IsNumber() @Min(-180) @Max(180) longitude?: number;
}

export class RequestDispatchEventDto {
  @IsIn(['declined']) type: 'declined';
  @IsUUID() offerId: string;
}

export class DispatchResponseDto {
  @IsIn(['accept', 'decline']) decision: 'accept' | 'decline';
}

export class NotificationCapabilityDto {
  @IsInt() @IsIn([1, 2, 3, 4, 5, 6]) version: number;
}

export class NotificationReceiptDto {
  @IsOptional() @IsIn(['audio_started', 'audio_failed', 'audio_suppressed']) audioStage?: 'audio_started' | 'audio_failed' | 'audio_suppressed';
  @IsOptional() @IsISO8601() audioObservedAt?: string;
  @IsOptional() @IsIn(['PLAYER_STARTED', 'PLAYER_ERROR', 'AUDIO_FOCUS_DENIED', 'DEVICE_POLICY', 'BACKGROUND_START_DENIED', 'NOTIFICATIONS_DISABLED']) audioReason?: 'PLAYER_STARTED' | 'PLAYER_ERROR' | 'AUDIO_FOCUS_DENIED' | 'DEVICE_POLICY' | 'BACKGROUND_START_DENIED' | 'NOTIFICATIONS_DISABLED';
  @IsOptional() @IsIn(['received', 'displayed']) stage?: 'received' | 'displayed';
  @IsOptional() @IsISO8601() observedAt?: string;
  @IsOptional() @IsIn(['native', 'javascript']) source?: 'native' | 'javascript';
  @IsOptional() @IsIn(['NATIVE_CARD_FAILED', 'NATIVE_CARD_PENDING', 'NATIVE_FALLBACK_FAILED',
    'REQUEST_CHECK_UNAVAILABLE', 'REQUEST_NO_LONGER_AVAILABLE']) failureCode?: string;
}
