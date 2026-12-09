import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put, Query, Request, UseGuards } from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../users/entities/user.entity';
import { AdminFieldRequestsQuery, CreateFieldRequestDto, FieldRequestsQuery, ReferralCandidatesQuery, ReviewFieldRequestDto } from './field-management.dto';
import { FieldRequestsService } from './field-requests.service';

@Controller('partners/organizations/:id/field')
@Auth()
export class FieldRequestsController {
  constructor(private readonly requests: FieldRequestsService) {}
  @Get('referral-candidates')
  @SensitiveThrottle(15, 60000)
  @Header('Cache-Control', 'private, no-store')
  candidates(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Query() query: ReferralCandidatesQuery) { return this.requests.candidates(req.user.userId, id, query); }
  @Get('requests')
  @Header('Cache-Control', 'private, no-store')
  list(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Query() query: FieldRequestsQuery) { return this.requests.list(req.user.userId, id, query); }
  @Post('requests')
  @SensitiveThrottle(10, 60000)
  create(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateFieldRequestDto) { return this.requests.create(req.user.userId, id, dto); }
}

@Controller('partners/admin/organizations/:id/field/requests')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminFieldRequestsController {
  constructor(private readonly requests: FieldRequestsService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Param('id', ParseUUIDPipe) id: string, @Query() query: FieldRequestsQuery) { return this.requests.read(id, query); }
  @Put(':requestId')
  @SensitiveThrottle(20, 60000)
  review(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() dto: ReviewFieldRequestDto) { return this.requests.review(req.user.userId, id, requestId, dto); }
}

@Controller('partners/admin/field/requests')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
export class AdminFieldRequestsInboxController {
  constructor(private readonly requests: FieldRequestsService) {}
  @Get()
  @SensitiveThrottle(30, 60000)
  @Header('Cache-Control', 'private, no-store')
  list(@Query() query: AdminFieldRequestsQuery) { return this.requests.inbox(query); }
}
