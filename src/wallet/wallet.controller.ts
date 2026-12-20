import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Request,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { FlexPayCallbackDto } from '../payments/dto/payment.dto';
import {
  InitiateWalletTopUpDto,
  TransferWalletPointsDto,
  RequestWalletWithdrawalDto,
} from './dto/wallet.dto';
import { WalletService } from './wallet.service';
import { LegacyPageQuery } from '../common/legacy-page';
import { RecoverTopUpDto } from './dto/recover-topup.dto';
import { WalletWithdrawalsService } from './wallet-withdrawals.service';
import { HistoryPageDto } from '../common/pagination/history-page';
import { WalletCompatibilityInterceptor } from './wallet-compatibility.interceptor';

@ApiTags('Wallet')
@Controller('wallet')
@UseInterceptors(WalletCompatibilityInterceptor)
export class WalletController {
  constructor(
    private readonly walletService: WalletService,
    private readonly withdrawals: WalletWithdrawalsService,
  ) {}

  @Post('withdrawals')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @ApiOperation({
    summary: 'Token cash withdrawals disabled; returns 403 without reserving funds',
  })
  requestWithdrawal(@Request() req, @Body() dto: RequestWalletWithdrawalDto) {
    return this.withdrawals.request(req.user.userId, dto);
  }

  @Get('withdrawals')
  @Auth()
  @SensitiveThrottle(30, 60000)
  listWithdrawals(@Request() req) {
    return this.withdrawals.list(req.user.userId);
  }

  @Get('withdrawals/:id/status')
  @Auth()
  @SensitiveThrottle(20, 60000)
  withdrawalStatus(
    @Request() req,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.withdrawals.get(req.user.userId, id);
  }

  @Post('withdrawals/flexpay/callback')
  @Public()
  @SensitiveThrottle(120, 60000)
  async withdrawalCallback(@Body() dto: FlexPayCallbackDto) {
    await this.withdrawals.callback(dto);
    return { received: true };
  }

  @Get('me')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get current user Zwanga token wallet' })
  async getMyWallet(@Request() req) {
    return this.walletService.getSummary(req.user.userId);
  }

  @Get('ledger')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get current user Zwanga token ledger' })
  async getMyLedger(@Request() req, @Query() options: LegacyPageQuery = {}) {
    return this.walletService.getLedger(req.user.userId, options);
  }

  @Get('ledger/page')
  @Auth()
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get a cursor page of current user token ledger' })
  getMyLedgerPage(@Request() req, @Query() options: HistoryPageDto) {
    return this.walletService.getLedgerPage(req.user.userId, options);
  }

  @Post('topups')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Buy Zwanga tokens through FlexPay' })
  async initiateTopUp(@Request() req, @Body() dto: InitiateWalletTopUpDto) {
    return this.walletService.initiateTopUp(req.user.userId, dto);
  }

  @Post('transfers')
  @Auth()
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Share Zwanga tokens with another platform user' })
  async transferPoints(@Request() req, @Body() dto: TransferWalletPointsDto) {
    return this.walletService.transferPoints(req.user.userId, dto);
  }

  @Post('topups/flexpay/callback')
  @Public()
  @SensitiveThrottle(120, 60000)
  @ApiOperation({ summary: 'Receive FlexPay callback for wallet topups' })
  async handleTopUpCallback(@Body() dto: FlexPayCallbackDto) {
    await this.walletService.handleTopUpCallback(dto);
    return { received: true };
  }

  @Post('topups/recover')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Recover the original top-up or cancel it if it was never sent; never initiates a debit' })
  async recoverTopUp(@Request() req, @Body() dto: RecoverTopUpDto) {
    return this.walletService.recoverTopUp(req.user.userId, dto);
  }

  @Get('topups/:orderNumber/status')
  @Auth()
  @SensitiveThrottle(20, 60000)
  @ApiOperation({ summary: 'Check wallet topup payment status' })
  async checkTopUpStatus(
    @Request() req,
    @Param('orderNumber') orderNumber: string,
  ) {
    return this.walletService.checkTopUpPaymentStatus(
      req.user.userId,
      orderNumber,
    );
  }
}
