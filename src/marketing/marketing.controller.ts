import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Request,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { spreadsheetHeaders } from '../admin/spreadsheet';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { MARKETING_SEGMENTS } from './marketing-filter';
import { MarketingAnalytics } from './marketing.analytics';
import {
  AudienceDto,
  BudgetDto,
  ExportDto,
  OverviewDto,
  PageDto,
  PeriodDto,
  PromotionDto,
  ReviewDto,
  RevisionDto,
  TripsDto,
  TripsExportDto,
} from './marketing.dto';
import { tripsReport } from './marketing-trips.report';
import { marketingReport } from './marketing.report';
import { MarketingService } from './marketing.service';

type Actor = { user: { userId: string } };

@ApiTags('Marketing')
@Controller('admin/marketing')
@Auth()
@Roles(UserRole.MARKETING_MANAGER, UserRole.SUPER_ADMIN)
@SensitiveThrottle(30, 60000)
export class MarketingController {
  constructor(
    private readonly analytics: MarketingAnalytics,
    private readonly service: MarketingService,
  ) {}
  @Get('overview') overview(@Query() q: OverviewDto) {
    return this.analytics.overview(q);
  }
  /** Comptages de trajets en direct et sur une période, sans donnée personnelle. */
  @Get('trips')
  @Header('Cache-Control', 'no-store')
  trips(@Query() q: TripsDto) {
    return this.analytics.trips(q);
  }
  @Get('trips/export')
  @SensitiveThrottle(5, 60000)
  async tripsExport(
    @Request() r: Actor,
    @Query() q: TripsExportDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.analytics.trips(q);
    const report = await tripsReport(data, q.format);
    await this.service.exported(r.user.userId, {
      ...data.window,
      report: 'trips',
      interval: data.interval,
      format: q.format,
    });
    res.set(spreadsheetHeaders(report));
    return new StreamableFile(report.buffer);
  }
  @Get('zones') zones(@Query() q: PeriodDto) {
    return this.analytics.zones(q);
  }
  @Get('field-performance') field(@Query() q: PeriodDto) {
    return this.analytics.field(q);
  }
  @Get('segments') segments() {
    return { segments: MARKETING_SEGMENTS };
  }
  @Post('audiences/estimate') estimate(@Body() q: AudienceDto) {
    return this.analytics.audience(q);
  }
  @Get('campaigns/sms/:id/performance') performance(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.analytics.smsPerformance(id);
  }
  @Get('reports/export')
  @SensitiveThrottle(5, 60000)
  async export(
    @Request() r: Actor,
    @Query() q: ExportDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.analytics.overview(q);
    const report = await marketingReport(data, q.format);
    await this.service.exported(r.user.userId, {
      ...data.window,
      role: data.role,
      interval: data.interval,
      format: q.format,
    });
    res.set(spreadsheetHeaders(report));
    return new StreamableFile(report.buffer);
  }
  @Get('sms-budget')
  @Header('Cache-Control', 'no-store')
  budget() {
    return this.service.budget();
  }
  @Put('sms-budget')
  @Roles(UserRole.SUPER_ADMIN)
  setBudget(@Request() r: Actor, @Body() dto: BudgetDto) {
    return this.service.setBudget(r.user.userId, dto);
  }
  @Get('promotions') promotions(@Query() q: PageDto) {
    return this.service.promotions(q);
  }
  @Post('promotions') propose(@Request() r: Actor, @Body() dto: PromotionDto) {
    return this.service.propose(r.user.userId, dto);
  }
  @Post('promotions/:id/review')
  @Roles(UserRole.SUPER_ADMIN)
  review(
    @Request() r: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewDto,
  ) {
    return this.service.review(r.user.userId, id, dto);
  }
  @Post('promotions/:id/withdraw')
  withdraw(
    @Request() r: Actor,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevisionDto,
  ) {
    return this.service.withdraw(r.user.userId, id, dto);
  }
  @Get('audit') audit(@Query() q: PageDto) {
    return this.service.audit(q);
  }
}
