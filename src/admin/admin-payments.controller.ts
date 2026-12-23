import {
  Controller,
  Body,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { AdminPaymentReconciliationService } from './admin-payment-reconciliation.service';
import {
  PaymentReconciliationDto,
  PaymentReviewPageDto,
  ResumePaymentReviewDto,
} from './dto/payment-reconciliation.dto';

@ApiTags('Admin')
@Controller('admin/payments')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.SUPER_ADMIN)
export class AdminPaymentsController {
  constructor(
    private readonly reconciliation: AdminPaymentReconciliationService,
  ) {}

  @Get('reviews')
  @SensitiveThrottle(30, 60_000)
  listReviews(
    @Request() req: { user: { userId: string } },
    @Query() query: PaymentReviewPageDto,
  ) {
    return this.reconciliation.listReviews(
      req.user.userId,
      query.page,
      query.limit,
    );
  }

  @Post(':paymentId/review/resume')
  @HttpCode(200)
  @SensitiveThrottle(5, 60_000)
  resumeReview(
    @Request() req: { user: { userId: string } },
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: ResumePaymentReviewDto,
  ) {
    return this.reconciliation.resumeReview(
      req.user.userId,
      paymentId,
      dto.revision,
    );
  }

  @Post(':paymentId/reconcile')
  @HttpCode(200)
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({
    summary: 'Rapprocher une transaction existante sans réémission',
    description:
      'Vérifie le statut et applique le règlement métier idempotent. completed=false signifie résultat non confirmé, jamais un paiement réussi. Ne relance pas un retrait.',
  })
  reconcile(
    @Request() req: { user: { userId: string } },
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: PaymentReconciliationDto,
  ) {
    return this.reconciliation.reconcile(
      req.user.userId,
      paymentId,
      dto?.orderNumber,
    );
  }
}
