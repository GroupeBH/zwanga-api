import { Body, Controller, Get, Param, Post, Query, Request } from '@nestjs/common';
import { HistoryPageDto } from '../common/pagination/history-page';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { FlexPayCallbackDto } from '../payments/dto/payment.dto';
import { RequestDriverPayoutDto } from './dto/driver-settlement.dto';
import { DriverSettlementsService } from './driver-settlements.service';

@ApiTags('Driver Settlements')
@Controller('driver-settlements')
export class DriverSettlementsController {
  constructor(
    private readonly driverSettlementsService: DriverSettlementsService,
  ) {}

  @Get('me')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get current driver settlement balance' })
  async getMySummary(@Request() req) {
    return this.driverSettlementsService.getSummary(req.user.userId);
  }

  @Get('earnings')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get current driver earnings' })
  async getMyEarnings(@Request() req) {
    return this.driverSettlementsService.findDriverEarnings(req.user.userId);
  }

  @Get('earnings/page')
  @Auth()
  @SensitiveThrottle(60, 60000)
  getMyEarningsPage(@Request() req, @Query() options: HistoryPageDto) {
    return this.driverSettlementsService.findDriverEarningsPage(req.user.userId, options);
  }

  @Get('payouts/page')
  @Auth()
  @SensitiveThrottle(60, 60000)
  getMyPayoutsPage(@Request() req, @Query() options: HistoryPageDto) {
    return this.driverSettlementsService.findDriverPayoutsPage(req.user.userId, options);
  }

  @Get('trips/:tripId/revenue-summary')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({
    summary: 'Get the authenticated driver trip revenue summary',
  })
  async getTripRevenueSummary(@Request() req, @Param('tripId') tripId: string) {
    return this.driverSettlementsService.getTripRevenueSummary(
      req.user.userId,
      tripId,
    );
  }

  @Get('bookings/:bookingId/revenue-summary')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Afficher le gain du conducteur pour une réservation après dépose' })
  async getBookingRevenueSummary(@Request() req, @Param('bookingId') bookingId: string) {
    return this.driverSettlementsService.getBookingRevenueSummary(req.user.userId, bookingId);
  }

  @Get('payouts')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get current driver payouts' })
  async getMyPayouts(@Request() req) {
    return this.driverSettlementsService.findDriverPayouts(req.user.userId);
  }

  @Post('payouts')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Request a FlexPay Mobile Money driver payout' })
  async requestPayout(@Request() req, @Body() dto: RequestDriverPayoutDto) {
    return this.driverSettlementsService.requestPayout(req.user.userId, dto);
  }

  @Post('payouts/flexpay/callback')
  @Public()
  @SensitiveThrottle(120, 60000)
  @ApiOperation({ summary: 'Receive FlexPay callback for driver payouts' })
  async handlePayoutCallback(@Body() dto: FlexPayCallbackDto) {
    await this.driverSettlementsService.handlePayoutCallback(dto);
    return { received: true };
  }

  @Get('payouts/:orderNumber/status')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Check driver payout status' })
  async checkPayoutStatus(
    @Request() req,
    @Param('orderNumber') orderNumber: string,
  ) {
    return this.driverSettlementsService.checkPayoutStatus(
      req.user.userId,
      orderNumber,
    );
  }
}
