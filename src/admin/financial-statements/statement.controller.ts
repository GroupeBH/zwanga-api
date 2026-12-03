import {
  Controller,
  Get,
  Header,
  Logger,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Auth } from '../../auth/decorators/auth.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { UserRole } from '../../users/entities/user.entity';
import { StatementExportQuery, StatementQuery } from './statement-query';
import { StatementService } from './statement.service';
import { statementPdf, statementXls } from './statement-export';

@ApiTags('Admin Financial Statements')
@Controller('admin/finance/statements')
@UseGuards(RolesGuard)
@Auth()
@Roles(UserRole.ADMIN)
export class StatementController {
  private readonly logger = new Logger(StatementController.name);
  constructor(private readonly statements: StatementService) {}
  @Get()
  @Header('Cache-Control', 'no-store')
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({
    summary:
      'États de gestion en CDF, périodes inclusives de Kinshasa, 366 jours maximum',
  })
  get(@Query() query: StatementQuery) {
    return this.statements.generate(query);
  }

  @Get('export')
  @SensitiveThrottle(3, 60_000)
  @ApiOperation({
    summary: 'Exporter le même état de gestion en classeur XLS ou PDF',
  })
  async export(
    @Query() query: StatementExportQuery,
    @Req() req: { user: { userId: string } },
    @Res() res: Response,
  ) {
    const report = await this.statements.generate(query);
    const buffer =
      query.format === 'pdf'
        ? await statementPdf(report)
        : statementXls(report);
    // Actor and validated dates only. No identities of financial counterparties or amounts.
    this.logger.log(
      JSON.stringify({
        event: 'financial_statement_export',
        actorId: req.user.userId,
        from: report.period.from,
        to: report.period.to,
        format: query.format,
      }),
    );
    res.set({
      'Content-Type':
        query.format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.ms-excel; charset=utf-8',
      'Content-Disposition': `attachment; filename="zwanga-etats-financiers-${report.period.from}_${report.period.to}.${query.format}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(buffer);
  }
}
