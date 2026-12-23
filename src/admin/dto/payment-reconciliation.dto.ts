import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class PaymentReconciliationDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Matches(/^[!-~]+$/)
  orderNumber?: string;
}

export class PaymentReviewPageDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 25;
}

export class ResumePaymentReviewDto {
  @IsInt()
  @Min(0)
  @Max(2147483646)
  revision!: number;
}
