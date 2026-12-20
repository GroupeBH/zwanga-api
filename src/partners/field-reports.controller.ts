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
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { FieldReportsService } from './field-reports.service';
import { SaveFieldDailyReportDto } from './partners.dto';
import { AdminFieldReportQuery } from './field-report-query';

@ApiTags('Partners')
@Controller('partners/organizations/:id/field/reports')
@Auth()
export class FieldReportsController {
  constructor(private readonly reports: FieldReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Request() req: { user: { userId: string } },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.reports.list(req.user.userId, id);
  }

  @Post()
  @SensitiveThrottle(10, 60000)
  save(
    @Request() req: { user: { userId: string } },
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveFieldDailyReportDto,
  ) {
    return this.reports.save(req.user.userId, id, dto);
  }
}

/** Rapports des équipes terrain : le responsable marketing les lit ; seuls les admins voient chaque version. */
@ApiTags('Partners')
@Controller('partners/admin/organizations/:id/field/reports')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETING_MANAGER)
export class AdminFieldReportsController {
  constructor(private readonly reports: FieldReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Param('id', ParseUUIDPipe) id: string, @Query() query: AdminFieldReportQuery) {
    return this.reports.adminList(id, query);
  }

  @Get(':reportId/pdf')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @SensitiveThrottle(10, 60000)
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Param('reportId', ParseUUIDPipe) reportId: string) {
    return new StreamableFile(await this.reports.adminPdf(id, reportId), {
      type: 'application/pdf', disposition: `attachment; filename="rapport-terrain-${reportId}.pdf"`,
    });
  }

  @Get(':reportId/revisions')
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @Header('Cache-Control', 'private, no-store')
  revisions(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.reports.adminRevisions(id, reportId);
  }
}
