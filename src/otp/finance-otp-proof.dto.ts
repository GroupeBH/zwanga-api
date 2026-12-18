import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';

/** Optional only while requesting a challenge; the mutation guard requires it. */
export class FinanceOtpProofDto {
  @ApiProperty({
    required: false,
    description: 'OTP lié à cette opération financière.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/)
  otpCode?: string;
}
