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

/** Le responsable marketing suit les demandes ; seul un admin les tranche (un parrainage ouvre des commissions). */
/** Le filleul réclamé est un utilisateur : le responsable n'en voit que le prénom et l'initiale. */
function withoutTargetSurname<T extends { items: { targetLastName?: string | null }[] }>(page: T): T {
  return { ...page, items: page.items.map((item) => ({ ...item, targetLastName: item.targetLastName ? `${item.targetLastName[0]}.` : item.targetLastName })) };
}

@Controller('partners/admin/organizations/:id/field/requests')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER)
export class AdminFieldRequestsController {
  constructor(private readonly requests: FieldRequestsService) {}
  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Request() req: { user: { role: string } }, @Param('id', ParseUUIDPipe) id: string, @Query() query: FieldRequestsQuery) {
    const items = this.requests.read(id, query);
    return req.user.role === UserRole.MARKETING_MANAGER ? items.then(withoutTargetSurname) : items;
  }
  @Put(':requestId')
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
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
