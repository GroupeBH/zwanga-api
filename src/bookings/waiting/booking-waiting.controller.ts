import { Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Put, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { BookingWaitingService } from './booking-waiting.service';
import { DeclineBookingStopDto, RequestBookingStopDto } from './waiting.dto';

@ApiTags('Bookings')
@Controller('bookings/trip')
export class DriverRideActionsController {
  constructor(private readonly waiting: BookingWaitingService) {}

  @Get(':tripId/driver-actions')
  @Auth()
  @SensitiveThrottle(30, 60_000)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read open waiting and destination actions for the current driver' })
  read(@Request() req, @Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.waiting.readDriverActions(tripId, req.user.userId);
  }
}

@ApiTags('Bookings')
@Controller('bookings/:id')
export class BookingWaitingController {
  constructor(private readonly waiting: BookingWaitingService) {}

  @Get('waiting')
  @Auth()
  @SensitiveThrottle(60, 60_000)
  @ApiOperation({ summary: 'Read pickup waiting, stops and waiting fees of a booking for a participant' })
  read(@Request() req, @Param('id', ParseUUIDPipe) id: string) {
    return this.waiting.read(id, req.user.userId);
  }

  @Post('stops')
  @Auth()
  @SensitiveThrottle(5, 60_000)
  @ApiOperation({ summary: 'Onboard passenger requests a stop (5 free minutes, then a fee per minute)' })
  request(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestBookingStopDto) {
    return this.waiting.requestStop(id, req.user.userId, dto);
  }

  @Post('stops/:stopId/start')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Driver starts the requested stop once the vehicle is halted' })
  start(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string) {
    return this.waiting.startStop(id, stopId, req.user.userId);
  }

  @Post('stops/:stopId/decline')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Driver declines the requested stop' })
  decline(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string, @Body() dto: DeclineBookingStopDto) {
    return this.waiting.declineStop(id, stopId, req.user.userId, dto);
  }

  @Put('stops/:stopId/cancel')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Passenger withdraws a stop request before the driver starts it' })
  cancel(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string) {
    return this.waiting.cancelStop(id, stopId, req.user.userId);
  }

  @Post('stops/:stopId/end')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Passenger (back at the vehicle) or driver ends the stop; the waiting fee is added to the fare' })
  end(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('stopId', ParseUUIDPipe) stopId: string) {
    return this.waiting.endStop(id, stopId, req.user.userId);
  }
}
