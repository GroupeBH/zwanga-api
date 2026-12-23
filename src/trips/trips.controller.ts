import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Request,
  BadRequestException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { TripsService } from './trips.service';
import { compactDriverActivity } from './compact-driver-activity';
import { HistoryPageQuery } from '../common/history-page';
import { BookingsService } from '../bookings/bookings.service';
import {
  CreateTripDto,
  CreateRecurringTripDto,
  SearchTripsDto,
  UpdateTripDto,
  SearchByPointsDto,
  DriverEmergencyContactsDto,
  UpdateDriverLocationDto,
} from './dto/trip.dto';
import {
  ConfirmDriverTripInterruptionDto,
  DriverInterruptionFareQueryDto,
  DriverInterruptionDecisionDto,
  RejectTripInterruptionDto,
  RequestTripInterruptionDto,
} from './dto/trip-interruption.dto';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ADMIN_USER_ROLES } from '../users/user-role.policy';
import { publicTripResponse } from './trip-read-policy';
import { LegacyPageQuery } from '../common/legacy-page';

@ApiTags('Trips')
@Controller('trips')
export class TripsController {
  constructor(
    private readonly tripsService: TripsService,
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('discovery')
  @Public()
  @SensitiveThrottle(60, 60000)
  async discovery(@Body() query: SearchTripsDto) {
    const page = await this.tripsService.searchPage(query);
    return { ...page, data: page.data.map(publicTripResponse) };
  }

  @Post()
  @Auth()
  @SensitiveThrottle(10, 60000) // 10 requests per minute per IP
  @ApiOperation({
    summary: 'Create a new trip',
    description:
      "Permet à un utilisateur de créer un trajet. Si l'utilisateur est un passager et fournit un véhicule, il sera automatiquement promu en conducteur.",
  })
  async create(@Request() req, @Body() createTripDto: CreateTripDto) {
    return this.tripsService.create(req.user.userId, createTripDto);
  }

  @Get()
  @Public()
  @SensitiveThrottle(30, 60000) // 30 requests per minute per IP
  @ApiOperation({
    summary: 'Rechercher des trajets ou obtenir tous les trajets disponibles',
    description:
      "Recherche flexible par coordonnées : vous pouvez fournir uniquement departureCoordinates, uniquement arrivalCoordinates, ou les deux. Le rayon de recherche (departureRadiusKm, arrivalRadiusKm) est optionnel pour chaque point (défaut: 50 km). Si aucun critère n'est fourni, retourne tous les trajets disponibles.",
  })
  async findAll(@Query() searchTripsDto: SearchTripsDto) {
    // ES2023 DTO class fields exist even when the client supplied no query.
    // Keep explicit falsy filters (maxPrice=0, isFree=false) on the search path.
    if (Object.values(searchTripsDto).some((value) => value !== undefined)) {
      return (await this.tripsService.search(searchTripsDto)).map(publicTripResponse);
    }
    return (await this.tripsService.findAll()).map(publicTripResponse);
  }

  @Post('search/coordinates')
  @Public()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({
    summary: 'Rechercher des trajets par coordonnées',
    description:
      'Recherche flexible : vous pouvez fournir uniquement departureCoordinates, uniquement arrivalCoordinates, ou les deux. Le rayon de recherche est optionnel pour chaque point (défaut: 50 km).',
  })
  async searchByCoordinates(@Body() payload: SearchByPointsDto) {
    // Validate that at least one coordinate is provided
    if (!payload.departureCoordinates && !payload.arrivalCoordinates) {
      throw new BadRequestException(
        'Au moins un point (départ ou arrivée) doit être fourni pour la recherche',
      );
    }

    const {
      keywords,
      departureCoordinates,
      arrivalCoordinates,
      departureRadiusKm,
      arrivalRadiusKm,
      departureDate,
      minSeats,
      maxPrice,
      limit, cursor, sort,
    } = payload;

    return (await this.tripsService.search({
      keywords,
      departureCoordinates,
      arrivalCoordinates,
      departureRadiusKm,
      arrivalRadiusKm,
      departureDate,
      minSeats,
      maxPrice,
      limit, cursor, sort,
    })).map(publicTripResponse);
  }

  @Get('my-trips')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Get trips created by current user' })
  async findMyTrips(@Request() req, @Query('scope') scope?: string, @Query('view') view?: string) {
    const trips = await this.tripsService.findByDriver(req.user.userId, scope === 'activity');
    return scope === 'activity' && view === 'compact' ? compactDriverActivity(trips) : trips;
  }

  @Get('my-trips/history')
  @Auth()
  @SensitiveThrottle(60, 60000)
  async history(@Request() req, @Query() query: HistoryPageQuery) {
    return this.tripsService.findDriverHistory(req.user.userId, query);
  }

  @Post('recurring')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary: 'Create a recurring trip template',
    description:
      'Permet à un conducteur de créer un schéma récurrent et de générer automatiquement les prochaines occurrences.',
  })
  async createRecurring(
    @Request() req,
    @Body() createRecurringTripDto: CreateRecurringTripDto,
  ) {
    return this.tripsService.createRecurring(
      req.user.userId,
      createRecurringTripDto,
    );
  }

  @Get('recurring/my')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Get recurring trip templates created by current user',
  })
  async findMyRecurringTrips(@Request() req) {
    return this.tripsService.findRecurringByDriver(req.user.userId);
  }

  @Put('recurring/:id/pause')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Pause a recurring trip template' })
  async pauseRecurringTrip(@Request() req, @Param('id') id: string) {
    return this.tripsService.pauseRecurring(id, req.user.userId);
  }

  @Put('recurring/:id/resume')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Resume a recurring trip template' })
  async resumeRecurringTrip(@Request() req, @Param('id') id: string) {
    return this.tripsService.resumeRecurring(id, req.user.userId);
  }

  @Get('all-trips')
  @Roles(...ADMIN_USER_ROLES)
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Get all trips completed or not' })
  async findAllTrips(@Query() query: LegacyPageQuery) {
    return this.tripsService.findAllTrips(query);
  }

  @Put(':id/driver-location')
  @Auth()
  @SensitiveThrottle(60, 60000)
  @ApiOperation({ summary: 'Update driver location for an active trip' })
  async updateDriverLocation(
    @Request() req,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDriverLocationDto,
  ) {
    const location = await this.tripsService.updateDriverLocation(
      req.user.userId,
      id,
      dto.coordinates,
      {
        accuracyMeters: dto.accuracy,
        speedMetersPerSecond: dto.speed,
        headingDegrees: dto.heading,
        recordedAt: dto.recordedAt,
        samples: dto.samples,
      },
    );
    return { ...location, autoProgress: { tripId: id, events: [] } };
  }

  @Get(':id/driver-location')
  @Auth()
  @SensitiveThrottle(120, 60000)
  @ApiOperation({ summary: 'Get driver location for an active trip' })
  async getDriverLocation(@Request() req, @Param('id') id: string) {
    return this.tripsService.getDriverLocationForUser(id, req.user.userId);
  }

  @Get(':id')
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get a trip by ID' })
  async findOne(@Param('id') id: string, @Request() req) {
    return this.tripsService.findOneForViewer(id, req.user.userId);
  }

  @Post(':id/reprogram')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Reprogrammer un trajet expiré en nouvelle publication, sans reprendre ses réservations' })
  async reprogram(@Request() req, @Param('id') id: string, @Body() dto: UpdateTripDto) {
    return this.tripsService.reprogram(id, req.user.userId, dto);
  }

  @Put(':id')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary: 'Update a trip',
    description:
      "Permet de modifier un trajet existant, y compris l'adresse de départ et/ou d'arrivée.",
  })
  async update(
    @Request() req,
    @Param('id') id: string,
    @Body() updateTripDto: UpdateTripDto,
  ) {
    return this.tripsService.update(id, req.user.userId, updateTripDto);
  }

  @Put(':id/start')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Start a trip' })
  async startTrip(@Request() req, @Param('id') id: string) {
    return this.tripsService.startTrip(id, req.user.userId);
  }

  @Put(':id/driver-emergency-contacts')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary:
      "Select driver's emergency contacts for trip WhatsApp safety notifications",
  })
  async setDriverEmergencyContacts(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: DriverEmergencyContactsDto,
  ) {
    return this.tripsService.setDriverEmergencyContacts(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/pause')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Pause/interrupt an active trip' })
  async pauseTrip(@Request() req, @Param('id') id: string) {
    return this.tripsService.pauseTrip(id, req.user.userId);
  }

  @Get(':id/interruption-request/fare')
  @Auth()
  @SensitiveThrottle(20, 60000)
  async interruptionFare(@Param('id') id: string, @Request() req, @Query() dto: DriverInterruptionFareQueryDto) {
    return this.tripsService.getDriverInterruptionFare(id, req.user.userId, dto);
  }

  @Put(':id/interruption-request/decision')
  @Auth()
  @SensitiveThrottle(20, 60000)
  async interruptionDecision(@Param('id') id: string, @Request() req, @Body() dto: DriverInterruptionDecisionDto) {
    return this.tripsService.decideDriverInterruption(id, req.user.userId, dto);
  }

  @Post(':id/interruption-request')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary:
      'Request interruption of an active trip; onboard passengers must confirm',
  })
  async requestTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: RequestTripInterruptionDto,
  ) {
    return this.tripsService.requestDriverTripInterruption(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/interruption-request/cancel')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Cancel a pending driver interruption request' })
  async cancelTripInterruption(@Request() req, @Param('id') id: string) {
    return this.tripsService.cancelDriverTripInterruption(id, req.user.userId);
  }

  @Put(':id/interruption-request/confirm')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Confirm a driver interruption request as an onboard passenger',
  })
  async confirmTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: ConfirmDriverTripInterruptionDto,
  ) {
    return this.tripsService.confirmDriverTripInterruption(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/interruption-request/reject')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Reject a driver interruption request as an onboard passenger',
  })
  async rejectTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: RejectTripInterruptionDto,
  ) {
    return this.tripsService.rejectDriverTripInterruption(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/complete')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Complete/end an active trip (driver only)' })
  async completeTrip(@Request() req, @Param('id') id: string) {
    await this.bookingsService.evaluateAutomaticRideProgressForTrip(id);
    return this.tripsService.completeTrip(id, req.user.userId);
  }

  @Put(':id/make-public')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary: 'Make a private trip public',
    description:
      "Permet au passager qui a créé la demande de trajet d'autoriser que le trajet devienne public. Le conducteur du trajet doit avoir passé le KYC et avoir au moins un véhicule actif pour que le trajet soit effectivement publié.",
  })
  async makeTripPublic(@Request() req, @Param('id') id: string) {
    return this.tripsService.makeTripPublic(id, req.user.userId);
  }

  @Delete(':id')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary:
      'Withdraw a never-started publication without active bookings; retain its history',
  })
  async remove(@Request() req, @Param('id') id: string) {
    await this.tripsService.remove(id, req.user.userId);
    return { message: 'Trajet retiré de la publication. Historique conservé.' };
  }
}
