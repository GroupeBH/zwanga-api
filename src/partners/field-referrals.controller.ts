import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  Request,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import {
  FieldReferralsQuery,
  FieldReferralTripsQuery,
} from './field-referrals.dto';
import { FieldReferralsService } from './field-referrals.service';

interface AuthenticatedRequest {
  user: { userId: string };
}

/**
 * Lecture seule : un agent terrain ne voit que ses propres filleuls. Le téléphone n'apparaît
 * jamais dans la liste ni la fiche ; seule la route `contact` le donne, au clic sur WhatsApp.
 */
@ApiTags('Partners')
@Controller('partners/organizations/:id/field/referrals')
@Auth()
@SensitiveThrottle(60, 60000)
export class FieldReferralsController {
  constructor(private readonly referrals: FieldReferralsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: FieldReferralsQuery,
  ) {
    return this.referrals.list(req.user.userId, id, query);
  }

  @Get(':userId')
  @Header('Cache-Control', 'private, no-store')
  detail(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.referrals.detail(req.user.userId, id, userId);
  }

  @Get(':userId/contact')
  @SensitiveThrottle(20, 60000)
  @Header('Cache-Control', 'private, no-store')
  contact(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.referrals.contact(req.user.userId, id, userId);
  }

  @Get(':userId/trips')
  @Header('Cache-Control', 'private, no-store')
  trips(
    @Request() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query() query: FieldReferralTripsQuery,
  ) {
    return this.referrals.trips(req.user.userId, id, userId, query);
  }
}
