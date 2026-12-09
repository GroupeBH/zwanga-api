import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Request } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { BookingDestinationChangesService } from './booking-destination-changes.service';
import { DestinationRecoveryService } from './destination-recovery.service';
import { DestinationRecoveryDto } from './destination-recovery.dto';
import { DecideBookingDestinationChangeDto, PreviewBookingDestinationChangeDto, RequestBookingDestinationChangeDto } from './destination-change.dto';

@ApiTags('Bookings')
@Controller('bookings/:id/destination-change')
export class BookingDestinationChangesController {
  constructor(private readonly destinationChanges: BookingDestinationChangesService,
    private readonly recovery: DestinationRecoveryService) {}

  @Get('recovery')
  @Auth()
  @SensitiveThrottle(30, 60_000)
  readRecovery(@Request() req, @Param('id', ParseUUIDPipe) id: string) {
    return this.recovery.read(id, req.user.userId);
  }

  @Post('recovery')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  chooseRecovery(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DestinationRecoveryDto) {
    return this.recovery.choose(id, req.user.userId, dto);
  }

  @Post('preview')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Preview an onboard passenger destination change and its fare' })
  preview(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PreviewBookingDestinationChangeDto) {
    return this.destinationChanges.preview(id, req.user.userId, dto);
  }

  @Post()
  @Auth()
  @SensitiveThrottle(5, 60_000)
  @ApiOperation({ summary: 'Passenger requests a destination change after explicitly confirming the quoted fare' })
  request(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestBookingDestinationChangeDto) {
    return this.destinationChanges.request(id, req.user.userId, dto);
  }

  @Get()
  @Auth()
  @SensitiveThrottle(30, 60_000)
  @ApiOperation({ summary: 'Read the latest destination-change request for a booking participant' })
  read(@Request() req, @Param('id', ParseUUIDPipe) id: string) {
    return this.destinationChanges.read(id, req.user.userId);
  }

  @Post('decision')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Driver accepts or refuses the passenger destination change and its displayed fare' })
  decide(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideBookingDestinationChangeDto) {
    return this.destinationChanges.decide(id, req.user.userId, dto);
  }

  @Put('cancel')
  @Auth()
  @SensitiveThrottle(10, 60_000)
  @ApiOperation({ summary: 'Passenger cancels a destination change before the driver responds' })
  cancel(@Request() req, @Param('id', ParseUUIDPipe) id: string) {
    return this.destinationChanges.cancel(id, req.user.userId);
  }
}
