import {
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
} from 'class-validator';
import { CreditMutationDto } from '../shared/credit.dto';

export class OpenCreditRefundReviewDto extends CreditMutationDto {
  @IsString() @Length(10, 1000) reason: string;
}

export class ProposeCreditRefundDto extends OpenCreditRefundReviewDto {
  @IsInt() @Min(0) expectedRevision: number;
  // Explicit CDF cents, including zero. Neither amount is a wallet instruction.
  @IsString() @Matches(/^(0|[1-9][0-9]{0,12})$/) refundMinor: string;
  @IsString() @Matches(/^(0|[1-9][0-9]{0,12})$/) debtReliefMinor: string;
}

export class DecideCreditRefundDto extends OpenCreditRefundReviewDto {
  @IsInt() @Min(0) expectedRevision: number;
  @IsUUID() proposalId: string;
  @IsIn(['approve', 'reject']) decision: 'approve' | 'reject';
}
