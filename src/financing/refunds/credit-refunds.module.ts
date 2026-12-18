import { Module } from '@nestjs/common';
import { CreditCoreModule } from '../shared/credit-shared.module';
import { CreditRefundReviewRepository } from './credit-refund-review.repository';
import { CreditRefundReviewsService } from './credit-refund-reviews.service';
import { CreditRefundReviewsController } from './credit-refund-reviews.controller';

@Module({
  imports: [CreditCoreModule],
  controllers: [CreditRefundReviewsController],
  providers: [CreditRefundReviewRepository, CreditRefundReviewsService],
  exports: [CreditRefundReviewRepository],
})
export class CreditRefundsModule {}
