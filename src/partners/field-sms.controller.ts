import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { SmsHttpErrors } from '../sms-marketing/sms.http-errors';
import { FieldSmsDto } from './field-sms.dto';
import { FieldSmsService } from './field-sms.service';

interface AuthenticatedRequest {
  user: { userId: string };
}

/**
 * SMS d'un agent terrain à ses propres filleuls, envoyés par Zwanga. Les numéros ne sortent jamais
 * du serveur : l'agent choisit des filleuls, le serveur résout et filtre leurs numéros.
 */
@ApiTags('Partners')
@Controller('partners/organizations/:id/field/sms')
@UseFilters(SmsHttpErrors)
@Auth()
export class FieldSmsController {
  constructor(private readonly sms: FieldSmsService) {}

  @Get()
  @SensitiveThrottle(30, 60000)
  @Header('Cache-Control', 'private, no-store')
  status(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sms.status(req.user.userId, id);
  }

  @Post()
  @SensitiveThrottle(6, 60000)
  @Header('Cache-Control', 'private, no-store')
  send(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FieldSmsDto,
  ) {
    return this.sms.send(req.user.userId, id, dto);
  }
}
