import { Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Post, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { CreateTripShareLinkDto } from './dto/trip-share.dto';
import { TrackingService } from './tracking.service';

@ApiTags('Tracking')
@Controller('tracking')
export class TrackingController {
  constructor(private readonly trackingService: TrackingService) {}

  @Post('trips/:tripId/share-links')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary: 'Create a public tracking link for a trip',
    description:
      "Génère un lien web limité dans le temps pour permettre à un proche de suivre un trajet sans installer l'application.",
  })
  async createTripShareLink(
    @Request() req,
    @Param('tripId', ParseUUIDPipe) tripId: string,
    @Body() dto: CreateTripShareLinkDto,
  ) {
    return this.trackingService.createTripShareLink(
      req.user.userId,
      tripId,
      dto,
    );
  }

  @Delete('trips/:tripId/share-links/:linkId')
  @Auth()
  @SensitiveThrottle(30, 60000)
  revokeTripShareLink(
    @Request() req,
    @Param('tripId', ParseUUIDPipe) tripId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
  ) {
    return this.trackingService.revokeTripShareLink(req.user.userId, tripId, linkId);
  }

  @Get('public/:token')
  @Header('Cache-Control', 'private, no-store')
  @Public()
  @SensitiveThrottle(120, 60000)
  @ApiOperation({
    summary: 'Read a public trip tracking link',
    description:
      'Retourne les informations publiques de suivi du trajet pour une page web sans authentification.',
  })
  async getPublicTripTracking(@Param('token') token: string) {
    return this.trackingService.getPublicTripTracking(token);
  }
}
