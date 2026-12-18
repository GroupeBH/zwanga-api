import { BookingResponseInterceptor } from './booking-response.interceptor';
import {
  UseInterceptors,
  ParseUUIDPipe,
  Controller,
  Get,
  Post,
  Put,
  Param,
  Body,
  Request,
  Query,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { BookingsService } from './bookings.service';
import { DestinationExitQuotesService } from './destination-changes/destination-exit-quotes.service';
import { AcceptBookingDto, BookingInvitationResponseDto } from './dto/booking.dto';
import { PassengerInterruptionPreviewDto } from './dto/interruption-preview.dto';
import { HistoryPageQuery } from '../common/history-page';
import { randomUUID } from 'crypto';
import { RideDeclarationsService } from '../ride-declarations/ride-declarations.service';
import { CreateBookingDto, UpdateBookingStatusDto, RejectBookingDto, ConfirmPickupDto, ConfirmDropoffDto, ReportBookingProblemDto, UpdatePassengerLocationDto, UpdateBookingPaymentModeDto } from './dto/booking.dto';
import { SendWhatsAppNotificationDto } from './dto/send-whatsapp-notification.dto';
import { Auth } from '../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { InitiatePaymentDto } from '../payments/dto/payment.dto';
import {
  CancelPassengerTripInterruptionDto,
  RejectTripInterruptionDto,
  RequestTripInterruptionDto,
} from '../trips/dto/trip-interruption.dto';

@ApiTags('Bookings')
@UseInterceptors(BookingResponseInterceptor)
@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService, private readonly rideDeclarations: RideDeclarationsService,
    private readonly exitQuotes: DestinationExitQuotesService) { }

  // Older clients use these URLs and obey the same stage-specific authorization.
  private async declareLegacy(id: string, userId: string, stage: 'pickup' | 'dropoff', actor: 'driver' | 'passenger') {
    await this.rideDeclarations.declare(id, userId, {
      eventId: randomUUID(), actorUserId: userId, stage, decision: 'confirm', occurredAt: new Date().toISOString(),
    }, actor);
    return this.bookingsService.findOne(id);
  }

  @Post()
  @Auth()
  // @Roles(UserRole.PASSENGER)
  @SensitiveThrottle(10, 60000) // 10 requests per minute per IP
  @ApiOperation({
    summary: 'Create a new booking',
    description:
      "La réservation de 1 ou 2 places ne requiert pas de KYC approuvé, sauf si le conducteur l'exige. Au-delà de 2 places, le KYC du passager doit être approuvé.",
  })
  async create(@Request() req, @Body() createBookingDto: CreateBookingDto) {
    return this.bookingsService.create(req.user.userId, createBookingDto);
  }

  @Post(':id/pay')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @ApiOperation({
    summary: 'Initiate electronic payment for a booking',
    description:
      "Disponible uniquement après l'arrivée du passager. Calcule le montant côté backend puis initialise le paiement FlexPay ou PawaPay.",
  })
  async initiatePayment(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: InitiatePaymentDto,
  ) {
    return this.bookingsService.initiateBookingPayment(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/payment-mode')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Update payment mode for a booking',
    description:
      "Enregistre le moyen choisi sans débiter avant l'arrivée. Après l'arrivée, sélectionner les jetons déclenche le débit si nécessaire.",
  })
  async updatePaymentMode(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: UpdateBookingPaymentModeDto,
  ) {
    return this.bookingsService.updatePaymentMode(
      id,
      req.user.userId,
      dto.paymentMode,
    );
  }

  @Get('payments/:orderNumber/status')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Check a trip booking payment status and update the booking',
  })
  async checkPaymentStatus(
    @Request() req,
    @Param('orderNumber') orderNumber: string,
  ) {
    return this.bookingsService.checkBookingPaymentStatus(
      req.user.userId,
      orderNumber,
    );
  }

  @Get('my-bookings')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Get all bookings of the current user' })
  async findMyBookings(@Request() req, @Query('scope') scope?: string) {
    return this.bookingsService.findAllByPassenger(req.user.userId, scope === 'activity');
  }

  @Get('my-bookings/history')
  @Auth()
  @SensitiveThrottle(60, 60000)
  async history(@Request() req, @Query() query: HistoryPageQuery) {
    return this.bookingsService.findPassengerHistory(req.user.userId, query);
  }

  @Get('my-bookings/trip/:tripId')
  @Auth()
  @SensitiveThrottle(60, 60000)
  async mineForTrip(@Request() req, @Param('tripId', new ParseUUIDPipe()) tripId: string) {
    return this.bookingsService.findMineForTrip(req.user.userId, tripId);
  }

  @Get('trip/:tripId')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Get all bookings for a trip (driver only)' })
  async findByTrip(@Request() req, @Param('tripId') tripId: string) {
    return this.bookingsService.findAllByTrip(tripId, req.user.userId);
  }

  @Get(':id')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get a booking by ID (passenger or trip driver only)' })
  async findOne(@Request() req, @Param('id', ParseUUIDPipe) id: string) {
    return this.bookingsService.findOneForViewer(id, req.user.userId);
  }

  @Put(':id/status')
  @Auth()
  // @Roles(UserRole.DRIVER)
  @SensitiveThrottle(20, 60000) // 20 requests per minute per IP
  @ApiOperation({ summary: 'Update booking status (driver only)' })
  async updateStatus(
    @Request() req,
    @Param('id') id: string,
    @Body() updateStatusDto: UpdateBookingStatusDto,
  ) {
    return this.bookingsService.updateStatus(id, req.user.userId, updateStatusDto);
  }

  @Put(':id/accept')
  @Auth()
  // @Roles(UserRole.DRIVER)
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Accept a booking (driver only)' })
  async accept(@Request() req, @Param('id') id: string, @Body() body: AcceptBookingDto) {
    return this.bookingsService.acceptBooking(id, req.user.userId, body?.acceptedPricePerSeat);
  }

  @Put(':id/respond-invitation')
  @Auth()
  @SensitiveThrottle(20, 60000)
  async respondToInvitation(@Request() req: { user: { userId: string } },
    @Param('id', ParseUUIDPipe) id: string, @Body() body: BookingInvitationResponseDto) {
    return this.bookingsService.respondToInvitation(id, req.user.userId, body.accept);
  }

  @Put(':id/reject')
  @Auth()
  // @Roles(UserRole.DRIVER)
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Reject a booking with a reason (driver only)' })
  async reject(
    @Request() req,
    @Param('id') id: string,
    @Body() rejectBookingDto: RejectBookingDto,
  ) {
    return this.bookingsService.rejectBooking(id, req.user.userId, rejectBookingDto.reason);
  }

  @Put(':id/cancel')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Cancel a booking (passenger or driver before pickup)' })
  async cancel(@Request() req, @Param('id') id: string) {
    await this.bookingsService.cancel(id, req.user.userId);
    return { message: "Réservation annulée avec succès." };
  }

  @Post(':id/interruption-request/preview')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Estimer le montant d’une descente anticipée sans la demander' })
  async previewTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: PassengerInterruptionPreviewDto,
    @Query('purpose') purpose?: string,
  ) {
    if (purpose === 'early_stop') {
      return this.bookingsService.estimatePassengerStop(id, req.user.userId);
    }
    return this.exitQuotes.preview(id, req.user.userId, dto.coordinates);
  }

  @Post(':id/interruption-request')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary:
      'Request an early trip interruption for this passenger booking',
  })
  async requestTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: RequestTripInterruptionDto,
  ) {
    return this.bookingsService.requestPassengerTripInterruption(
      id,
      req.user.userId,
      dto,
    );
  }

  @Put(':id/interruption-request/cancel')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Cancel a pending passenger interruption request' })
  async cancelTripInterruption(@Request() req, @Param('id') id: string,
    @Body() dto: CancelPassengerTripInterruptionDto) {
    return this.bookingsService.cancelPassengerTripInterruption(
      id,
      req.user.userId,
      dto?.requestId,
    );
  }

  @Put(':id/interruption-request/confirm')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Confirm a passenger early interruption request (driver only)',
  })
  async confirmTripInterruption(@Request() req, @Param('id') id: string) {
    return this.bookingsService.confirmPassengerTripInterruption(
      id,
      req.user.userId,
    );
  }

  @Put(':id/interruption-request/reject')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({
    summary: 'Reject a passenger early interruption request (driver only)',
  })
  async rejectTripInterruption(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: RejectTripInterruptionDto,
  ) {
    return this.bookingsService.rejectPassengerTripInterruption(
      id,
      req.user.userId,
      dto.reason,
    );
  }

  @Get(':id/driver-contact')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get driver contact information for a booking' })
  async getDriverContact(@Request() req, @Param('id') id: string) {
    return this.bookingsService.getDriverContact(id, req.user.userId);
  }

  @Post(':id/whatsapp-notification-data')
  @Auth()
  @SensitiveThrottle(10, 60000) // Limiter à 10 requêtes par minute
  @ApiOperation({
    summary: 'Récupérer les données pour envoyer des notifications WhatsApp aux contacts d\'urgence (2 à 3 contacts)',
    description:
      'Retourne le message formaté et les informations des contacts d\'urgence sélectionnés. Le frontend se charge de l\'envoi WhatsApp.',
  })
  async getWhatsAppNotificationData(
    @Request() req,
    @Param('id') id: string,
    @Body() sendDto: SendWhatsAppNotificationDto,
  ) {
    return this.bookingsService.getWhatsAppNotificationData(
      id,
      req.user.userId,
      sendDto,
    );
  }

  @Put(':id/confirm-pickup')
  @Auth()
  // @Roles(UserRole.DRIVER)
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Confirm pickup: driver alone for request-origin trips, both parties for published trips' })
  async confirmPickup(@Request() req, @Param('id') id: string, @Body() dto: ConfirmPickupDto) {
    return this.declareLegacy(id, req.user.userId, 'pickup', 'driver');
  }

  @Put(':id/confirm-pickup-passenger')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Confirm pickup by passenger for a published trip only' })
  async confirmPickupByPassenger(@Request() req, @Param('id') id: string, @Body() dto: ConfirmPickupDto) {
    return this.declareLegacy(id, req.user.userId, 'pickup', 'passenger');
  }

  @Put(':id/confirm-dropoff')
  @Auth()
  // @Roles(UserRole.DRIVER)
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Confirm arrival: driver alone for request-origin trips, existing passenger rule for published trips' })
  async confirmDropoff(@Request() req, @Param('id') id: string, @Body() dto: ConfirmDropoffDto) {
    return this.declareLegacy(id, req.user.userId, 'dropoff', 'driver');
  }

  @Put(':id/confirm-dropoff-passenger')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Confirm arrival and allow payment by the reservation holder for a published trip only' })
  async confirmDropoffByPassenger(@Request() req, @Param('id') id: string, @Body() dto: ConfirmDropoffDto) {
    return this.declareLegacy(id, req.user.userId, 'dropoff', 'passenger');
  }

  @Post(':id/report-problem')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Report a problem related to a booking (driver or passenger)' })
  async reportProblem(
    @Request() req,
    @Param('id') id: string,
    @Body() reportDto: ReportBookingProblemDto,
  ) {
    return this.bookingsService.reportBookingProblem(id, req.user.userId, reportDto);
  }

  @Put(':id/passenger-location')
  @Auth()
  @SensitiveThrottle(30, 60000) // 30 updates per minute (frequent updates for tracking)
  @ApiOperation({ summary: 'Update passenger current location (passenger only)' })
  async updatePassengerLocation(
    @Request() req,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateLocationDto: UpdatePassengerLocationDto,
  ) {
    return this.bookingsService.updatePassengerLocation(req.user.userId, id, updateLocationDto, { deferProgress: true });
  }

  @Get('trip/:tripId/passengers-locations')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get all passengers locations for a trip (driver only)' })
  async getPassengersLocations(@Request() req, @Param('tripId') tripId: string) {
    return this.bookingsService.getPassengersLocations(tripId, req.user.userId);
  }
}
