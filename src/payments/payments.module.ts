import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { FinanceOtpModule } from '../otp/finance-otp.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PaymentTransaction } from './entities/payment-transaction.entity';
import { PayoutRetry } from './entities/payout-retry.entity';
import { PawaPayRefund } from './entities/pawapay-refund.entity';
import { FlexPayService } from './flexpay.service';
import { PawaPayService } from './pawapay.service';
import { PaymentSettlementRegistry } from './payment-settlement.registry';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PawaPayOperationsController } from './pawapay-operations.controller';
import { PawaPayOperationsService } from './pawapay-operations.service';
import { PaymentReconciliationService } from './payment-reconciliation.service';
import { PaymentReviewRepository } from './payment-review.repository';

@Module({
  imports: [
    HttpModule,
    FinanceOtpModule,
    TypeOrmModule.forFeature([PaymentTransaction, PawaPayRefund, PayoutRetry]),
  ],
  controllers: [PaymentsController, PawaPayOperationsController],
  providers: [
    PaymentsService,
    FlexPayService,
    PawaPayService,
    PawaPayOperationsService,
    PaymentSettlementRegistry,
    PaymentReconciliationService,
    PaymentReviewRepository,
  ],
  exports: [PaymentsService, PaymentReviewRepository],
})
export class PaymentsModule {}
