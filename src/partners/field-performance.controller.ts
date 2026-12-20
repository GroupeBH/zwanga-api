import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Request, UseGuards } from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { AwardFieldBonusDto, FieldPerformanceQuery } from './field-performance.dto';
import { FieldPerformanceService } from './field-performance.service';
import { RequireFinanceOtp } from '../otp/finance-otp.guard';

@Controller('partners/organizations/:id/field/performance')
@Auth()
@SensitiveThrottle(30, 60000)
export class FieldPerformanceController {
  constructor(private readonly performance: FieldPerformanceService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  read(@Request() req: { user: { userId: string } }, @Param('id', ParseUUIDPipe) id: string, @Query() query: FieldPerformanceQuery) {
    return this.performance.read(req.user.userId, id, query);
  }
}

@Controller('partners/admin/field/performance')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER)
@SensitiveThrottle(30, 60000)
export class AdminFieldPerformanceController {
  constructor(private readonly performance: FieldPerformanceService) {}
  @Get() @Header('Cache-Control', 'private, no-store')
  ranking(@Request() req: { user: { role: string } }, @Query() query: FieldPerformanceQuery) {
    return this.performance.adminRanking(query, req.user.role !== UserRole.MARKETING_MANAGER);
  }
  @Post('bonus')
  @Roles(UserRole.SUPER_ADMIN)
  @RequireFinanceOtp('field_performance_bonus')
  award(@Request() req: { user: { userId: string } }, @Body() dto: AwardFieldBonusDto) { return this.performance.award(req.user.userId, dto); }
}
