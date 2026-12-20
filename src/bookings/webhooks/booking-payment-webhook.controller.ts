import { Body, Controller, Post, UseInterceptors } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { FlexPayCallbackDto } from '../../payments/dto/payment.dto';
import { BookingResponseInterceptor } from '../booking-response.interceptor';
import { BookingsService } from '../bookings.service';

@ApiTags('Bookings')
@UseInterceptors(BookingResponseInterceptor)
@Controller('bookings')
export class BookingPaymentWebhookController {
  constructor(private readonly bookingsService: BookingsService) {}

  // Validation, provider verification and idempotency remain in the payment use case.
  @Post('flexpay/callback')
  @Public()
  @SensitiveThrottle(120, 60000)
  @ApiOperation({
    summary: 'Receive FlexPay payment callback for trip bookings',
  })
  async handleFlexPayCallback(@Body() dto: FlexPayCallbackDto) {
    await this.bookingsService.handleFlexPayCallback(dto);
    return { received: true };
  }
}
