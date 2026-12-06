import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';
import { SensitiveThrottle } from '../../common/decorators/sensitive-throttle.decorator';
import { DiditKycService } from '../didit-kyc.service';

@ApiTags('Users')
@Controller('users')
export class DiditKycWebhookController {
  constructor(private readonly diditKycService: DiditKycService) {}

  // Signature verification and durable evidence scheduling stay in DiditKycService.
  @Post('kyc/didit/webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  @SensitiveThrottle(60, 60000)
  @ApiOperation({ summary: 'Receive signed Didit KYC webhook events' })
  async handleDiditKycWebhook(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: Record<string, unknown>,
  ) {
    return this.diditKycService.handleWebhook(headers, body);
  }
}
