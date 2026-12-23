import { ApiProperty, IntersectionType } from '@nestjs/swagger';
import { FinanceOtpProofDto } from '../../otp/finance-otp-proof.dto';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ResolvePayoutNotPaidDto } from '../../payments/dto/resolve-payout-not-paid.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class RequestPayoutReviewDto {
  @ApiProperty({
    description: 'Motif du signalement',
    minLength: 5,
    maxLength: 500,
  })
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;
}

export class ReconcileDriverPayoutDto {
  @ApiProperty({
    required: false,
    description:
      'Numéro obtenu de FlexPay ; vérifié avant association au retrait',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  orderNumber?: string;
}

// Existing business fields are preserved; the guard now requires financial OTP.
export class ResolveDriverPayoutDto extends IntersectionType(
  ResolvePayoutNotPaidDto,
  FinanceOtpProofDto,
) {}

export class ClosePayoutIncidentDto extends IntersectionType(
  RequestPayoutReviewDto,
  FinanceOtpProofDto,
) {
  @ApiProperty({
    description:
      'Référence du rapprochement financier effectué après succès tardif',
  })
  @Transform(trim)
  @IsString()
  @MinLength(5)
  @MaxLength(200)
  evidenceReference: string;
}

export class PayoutRecoveryListDto {
  @ApiProperty({ required: false, enum: ['review', 'pending', 'resolved'], description: 'Sans filtre : file historique à examiner. pending inclut tous les retraits en attente ; resolved inclut les échecs et annulations.' })
  @IsOptional()
  @IsIn(['review', 'pending', 'resolved'])
  view?: 'review' | 'pending' | 'resolved';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 50;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  offset = 0;
}
