import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import type { CreditActor } from '../shared/credit.store';
import { CreditPageDto } from '../shared/credit.dto';
import { CreditRefundReviewsService } from './credit-refund-reviews.service';
import {
  DecideCreditRefundDto,
  OpenCreditRefundReviewDto,
  ProposeCreditRefundDto,
} from './credit-refund-review.dto';

@ApiTags('Financing - refund reviews')
@Controller('zwanga-pro')
@Auth()
@SensitiveThrottle(20, 60000)
export class CreditRefundReviewsController {
  constructor(private readonly reviews: CreditRefundReviewsService) {}

  @Get('admin/refund-reviews')
  @Header('Cache-Control', 'no-store')
  list(@Request() req: { user: CreditActor }, @Query() page: CreditPageDto) {
    return this.reviews.list(req.user, page);
  }
  @Get('admin/refund-review-backlog')
  @Header('Cache-Control', 'no-store')
  backlog(@Request() req: { user: CreditActor }, @Query() page: CreditPageDto) {
    return this.reviews.backlog(req.user, page);
  }
  @Post('admin/contracts/:id/refund-review')
  @Header('Cache-Control', 'no-store')
  open(
    @Request() req: { user: CreditActor },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: OpenCreditRefundReviewDto,
  ) {
    return this.reviews.open(req.user, id, dto);
  }
  @Get('admin/refund-reviews/:id')
  @Header('Cache-Control', 'no-store')
  detail(
    @Request() req: { user: CreditActor },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reviews.detail(req.user, id);
  }
  @Get('admin/refund-reviews/:id/proposals')
  @Header('Cache-Control', 'no-store')
  history(
    @Request() req: { user: CreditActor },
    @Param('id', ParseUUIDPipe) id: string,
    @Query() page: CreditPageDto,
  ) {
    return this.reviews.history(req.user, id, page);
  }
  @Post('admin/refund-reviews/:id/proposals')
  @Header('Cache-Control', 'no-store')
  propose(
    @Request() req: { user: CreditActor },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProposeCreditRefundDto,
  ) {
    return this.reviews.propose(req.user, id, dto);
  }
  @Post('admin/refund-reviews/:id/decisions')
  @Header('Cache-Control', 'no-store')
  decide(
    @Request() req: { user: CreditActor },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideCreditRefundDto,
  ) {
    return this.reviews.decide(req.user, id, dto);
  }
}
