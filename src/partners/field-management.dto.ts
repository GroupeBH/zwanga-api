import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateIf } from 'class-validator';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

export class SaveAgentCardDto {
  @Transform(trim) @IsString() @Length(1, 80) firstName: string;
  @Transform(trim) @IsString() @Length(1, 80) lastName: string;
  @IsIn(['DRAFT', 'ACTIVE', 'REVOKED']) status: 'DRAFT' | 'ACTIVE' | 'REVOKED';
}
export class CreateFieldRequestDto {
  @IsIn(['CARD_CHANGE', 'REFERRAL_CLAIM']) kind: 'CARD_CHANGE' | 'REFERRAL_CLAIM';
  @ValidateIf((o) => o.kind === 'REFERRAL_CLAIM' || o.targetUserId !== undefined) @IsUUID() targetUserId?: string;
  @Transform(trim) @IsString() @Length(10, 1500) message: string;
}
export class FieldRequestsQuery {
  @IsOptional() @IsIn(['CARD_CHANGE', 'REFERRAL_CLAIM']) kind?: 'CARD_CHANGE' | 'REFERRAL_CLAIM';
  @IsOptional() @IsIn(['PENDING', 'APPROVED', 'REJECTED']) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number;
}
export class AdminFieldRequestsQuery extends FieldRequestsQuery {
  @IsOptional() @IsUUID() requestId?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(1, 100) search?: string;
}
export class ReferralCandidatesQuery {
  @Transform(trim) @IsString() @Length(3, 100) search: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page?: number;
}
export class ReviewFieldRequestDto {
  @IsIn(['APPROVED', 'REJECTED']) status: 'APPROVED' | 'REJECTED';
  @Transform(trim) @IsString() @Length(10, 300) note: string;
}
