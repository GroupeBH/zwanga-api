import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  ParseEnumPipe,
  Post,
  Put,
  Query,
  Request,
  Res,
  StreamableFile,
  UseInterceptors,
} from '@nestjs/common';
import { ExportConcurrencyInterceptor } from './export-concurrency.interceptor';
import { ApiTags, ApiOperation, ApiQuery } from '@nestjs/swagger';
import type { Response } from 'express';
import { AdminService } from './admin.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole, UserStatus } from '../users/entities/user.entity';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { UpdateTripDto } from '../trips/dto/trip.dto';
import { UpdateTripRequestDto } from '../trip-requests/dto/trip-request.dto';
import { BookingStatus } from '../bookings/entities/booking.entity';
import { AdminWalletAdjustmentDto } from './dto/admin-wallet.dto';
import { AdminAttachReferrerDto } from './dto/admin-referral.dto';
import { AdminReferralsService } from './admin-referrals.service';
import { TripStatementService } from './trip-statement.service';
import { CreateAdminAccountDto, ResetAdminAccountPasswordDto } from './dto/admin-account.dto';
import { spreadsheetHeaders, type SpreadsheetDownload } from './spreadsheet';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { ADMIN_USER_SORT_FIELDS } from './dto/admin-users.dto';
import { ResolvePayoutNotPaidDto } from '../payments/dto/resolve-payout-not-paid.dto';
import { RetryPayoutDto } from '../payments/dto/retry-payout.dto';
import { AdminBulkBookingsDto } from './dto/admin-bulk-bookings.dto';
import { runAdminBulk } from '../common/pagination/admin-bulk';
import { ApiAdminListQuery } from '../common/pagination/admin-query';
import { RequireFinanceOtp } from '../otp/finance-otp.guard';
import { AdminPhoneVerificationDto } from './dto/admin-phone-verification.dto';
import { AdminUserDetailsQuery, AdminUserHistoryKind } from './dto/user-history.dto';
import { HistoryPageQuery } from '../common/history-page';
import { AdminUserReferralsQuery } from './dto/admin-user-referrals.dto';

interface AuthenticatedAdminRequest {
  user: { userId: string };
}

@ApiTags('Admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly adminReferralsService: AdminReferralsService,
    private readonly tripStatementService: TripStatementService,
  ) {}

  private sendSpreadsheet(res: Response, file: SpreadsheetDownload) {
    res.set(spreadsheetHeaders(file));
    if ('stream' in file) {
      res.once('close', () => file.stream.destroy());
      if (res.destroyed) file.stream.destroy();
      return new StreamableFile(file.stream);
    }
    return new StreamableFile(file.buffer);
  }

  @Get('kyc/pending')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000) // 30 requests per minute per IP
  @ApiOperation({ summary: 'Get all pending KYC verifications' })
  async getPendingKycs(@Request() req) {
    return this.adminService.getPendingKycs();
  }

  @Get('kyc')
  @ApiAdminListQuery(['createdAt', 'updatedAt', 'status'])
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({
    summary: 'List all KYC documents as consultable history, optionally filtered by status',
  })
  async getKycDocuments(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('status') status?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
  ) {
    return this.adminService.getKycDocuments(page, limit, status, search, { from, to, sort });
  }

  @Get('kyc/:kycId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get one KYC document with user details' })
  async getKycDocument(@Param('kycId', new ParseUUIDPipe()) kycId: string) {
    return this.adminService.getKycDocument(kycId);
  }

  @Put('kyc/:kycId/verify')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(20, 60000) // 20 requests per minute per IP
  @ApiOperation({ summary: 'Verify or reject KYC document' })
  async verifyKyc(
    @Request() req: AuthenticatedAdminRequest,
    @Param('kycId', new ParseUUIDPipe()) kycId: string,
    @Body('approved') approved: boolean,
    @Body('reason') reason?: string,
    @Body('operationId') operationId?: string,
    @Body('reviewVersion') reviewVersion?: string,
  ) {
    return this.adminService.verifyKyc(
      kycId,
      req.user.userId,
      approved,
      reason,
      { operationId, reviewVersion },
    );
  }

  @Put('users/:userId/office-kyc')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({
    summary: 'Record an in-office KYC decision when the user has no dossier',
  })
  recordOfficeKyc(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body('approved') approved: boolean,
    @Body('reason') reason?: string,
  ) {
    return this.adminService.recordOfficeKyc(
      userId,
      req.user.userId,
      approved,
      reason,
    );
  }

  @Get('stats')
  @Auth()
  @Roles(UserRole.ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Platform counts for the marketing dashboard' })
  getMarketingStats(@Request() req: AuthenticatedAdminRequest) {
    return this.adminService.getMarketingStats(req.user.userId);
  }

  @Get('users/stats')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get platform user counts by role' })
  async getUserStats() {
    return this.adminService.getUserStats();
  }

  @Get('users')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000) // 30 requests per minute per IP
  @ApiOperation({ summary: 'Get all users (paginated)' })
  @ApiQuery({ name: 'status', enum: UserStatus, required: false })
  @ApiQuery({ name: 'sortBy', enum: ADMIN_USER_SORT_FIELDS, required: false })
  @ApiQuery({ name: 'sortOrder', enum: ['ASC', 'DESC'], required: false })
  @ApiQuery({
    name: 'vehicleType', enum: VehicleType, required: false,
    description: 'Users owning an active vehicle of this type; activeVehicleType reflects the matching type.',
  })
  async getAllUsers(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('role') role?: string,
    @Query('registeredFrom') registeredFrom?: string,
    @Query('registeredTo') registeredTo?: string,
    @Query('search') search?: string,
    @Query('vehicleType') vehicleType?: string,
    @Query('status') status?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: string,
  ) {
    return this.adminService.getAllUsers(
      page,
      limit,
      role,
      registeredFrom,
      registeredTo,
      search,
      vehicleType,
      status,
      sortBy,
      sortOrder,
    );
  }

  @Get('users/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiQuery({ name: 'status', enum: UserStatus, required: false })
  @ApiQuery({ name: 'sortBy', enum: ADMIN_USER_SORT_FIELDS, required: false })
  @ApiQuery({ name: 'sortOrder', enum: ['ASC', 'DESC'], required: false })
  @ApiOperation({
    summary:
      'Export users as an Excel .xls spreadsheet, with the same filters as the user list',
  })
  @ApiQuery({
    name: 'vehicleType', enum: VehicleType, required: false,
    description: 'Users owning an active vehicle of this type.',
  })
  async exportUsers(
    @Res({ passthrough: true }) res: Response,
    @Query('role') role?: string,
    @Query('registeredFrom') registeredFrom?: string,
    @Query('registeredTo') registeredTo?: string,
    @Query('search') search?: string,
    @Query('vehicleType') vehicleType?: string,
    @Query('status') status?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortOrder') sortOrder?: string,
  ) {
    const file = await this.adminService.exportUsersXls(
      role,
      registeredFrom,
      registeredTo,
      search,
      vehicleType,
      status,
      sortBy,
      sortOrder,
    );
    return this.sendSpreadsheet(res, file);
  }

  @Put('users/:userId/phone-verification')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Manually verify the current phone of an existing user without OTP' })
  verifyUserPhone(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminPhoneVerificationDto,
  ) {
    return this.adminService.verifyUserPhone(userId, req.user.userId, dto);
  }

  @Get('accounts')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List back-office administrator accounts' })
  async getAdminAccounts(
    @Request() req: AuthenticatedAdminRequest,
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
  ) {
    return this.adminService.getAdminAccounts(req.user.userId, page, limit);
  }

  @Post('accounts')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({
    summary:
      'Create a marketer account. A super admin can also create an administrator or marketing manager.',
  })
  async createAdminAccount(
    @Request() req: AuthenticatedAdminRequest,
    @Body() dto: CreateAdminAccountDto,
  ) {
    return this.adminService.createAdminAccount(req.user.userId, dto);
  }

  @Put('accounts/:userId/deactivate')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Deactivate a back-office administrator account' })
  async deactivateAdminAccount(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    return this.adminService.deactivateAdminAccount(req.user.userId, userId);
  }

  @Put('accounts/:userId/activate')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Reactivate a back-office administrator account' })
  async activateAdminAccount(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    return this.adminService.activateAdminAccount(req.user.userId, userId);
  }

  @Put('accounts/:userId/password')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({
    summary: 'Set a temporary password for a back-office administrator account',
  })
  async resetAdminAccountPassword(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: ResetAdminAccountPasswordDto,
  ) {
    return this.adminService.resetAdminAccountPassword(
      req.user.userId,
      userId,
      dto.newPassword,
    );
  }

  @Get('wallets')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List token wallets and their global summary' })
  async getWalletAccounts(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('search') search?: string,
  ) {
    return this.adminService.getWalletAccounts(page, limit, search);
  }

  @Get('wallets/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export token wallet balances as Excel .xls' })
  async exportWalletAccounts(
    @Res({ passthrough: true }) res: Response,
    @Query('search') search?: string,
  ) {
    const file = await this.adminService.exportWalletAccountsXls(search);
    return this.sendSpreadsheet(res, file);
  }

  @Get('wallets/ledger')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List the immutable token ledger' })
  async getWalletLedger(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('search') search?: string,
    @Query('type') type?: string,
  ) {
    return this.adminService.getWalletLedger(page, limit, search, type);
  }

  @Get('wallets/ledger/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export the token ledger as Excel .xls' })
  async exportWalletLedger(
    @Res({ passthrough: true }) res: Response,
    @Query('search') search?: string,
    @Query('type') type?: string,
  ) {
    const file = await this.adminService.exportWalletLedgerXls(search, type);
    return this.sendSpreadsheet(res, file);
  }

  @Get('payments')
  @ApiAdminListQuery(['createdAt', 'updatedAt', 'paidAt', 'status', 'amount', 'reference', 'provider'])
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List payment transactions' })
  async getAllPayments(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('status') status?: string,
    @Query('purpose') purpose?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
  ) {
    return this.adminService.getAllPayments(page, limit, status, purpose, search, { from, to, sort });
  }

  @Get('payments/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export payment transactions as Excel .xls' })
  async exportPayments(
    @Res({ passthrough: true }) res: Response,
    @Query('status') status?: string,
    @Query('purpose') purpose?: string,
    @Query('search') search?: string,
  ) {
    const file = await this.adminService.exportPaymentsXls(status, purpose, search);
    return this.sendSpreadsheet(res, file);
  }

  @Post('wallets/:userId/adjustments')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @RequireFinanceOtp('wallet_adjustment')
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Apply an audited token balance adjustment' })
  async adjustWallet(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId') userId: string,
    @Body() dto: AdminWalletAdjustmentDto,
  ) {
    return this.adminService.adjustWallet(
      req.user.userId,
      userId,
      dto.amount,
      dto.reason,
      dto.requestId,
    );
  }

  @Get('referrals/accounts')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List referral accounts and global balances' })
  getReferralAccounts(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('search') search?: string,
  ) {
    return this.adminReferralsService.getAccounts(page, limit, search);
  }

  @Get('referrals/accounts/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export referral accounts as Excel .xls' })
  async exportReferralAccounts(
    @Res({ passthrough: true }) res: Response,
    @Query('search') search?: string,
  ) {
    const file = await this.adminReferralsService.exportAccounts(search);
    return this.sendSpreadsheet(res, file);
  }

  @Get('referrals/rewards')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List referral rewards and commissions' })
  getReferralRewards(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.adminReferralsService.getRewards(page, limit, search, status);
  }

  @Get('referrals/rewards/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export referral rewards as Excel .xls' })
  async exportReferralRewards(
    @Res({ passthrough: true }) res: Response,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    const file = await this.adminReferralsService.exportRewards(search, status);
    return this.sendSpreadsheet(res, file);
  }

  @Get('referrals/withdrawals')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List referral withdrawal requests' })
  getReferralWithdrawals(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 25,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.adminReferralsService.getWithdrawals(
      page,
      limit,
      search,
      status,
    );
  }

  @Get('referrals/withdrawals/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export referral withdrawals as Excel .xls' })
  async exportReferralWithdrawals(
    @Res({ passthrough: true }) res: Response,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    const file = await this.adminReferralsService.exportWithdrawals(
      search,
      status,
    );
    return this.sendSpreadsheet(res, file);
  }

  @Post('referrals/withdrawals/:withdrawalId/reconcile')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Reconcile a referral withdrawal with FlexPay' })
  reconcileReferralWithdrawal(
    @Request() req: AuthenticatedAdminRequest,
    @Param('withdrawalId', ParseUUIDPipe) withdrawalId: string,
  ) {
    return this.adminReferralsService.reconcileWithdrawal(
      req.user.userId,
      withdrawalId,
    );
  }

  @Get('referrals/withdrawals/:withdrawalId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Détail du retrait de parrainage et preuve de résolution administrative' })
  getReferralWithdrawalDetail(@Param('withdrawalId', ParseUUIDPipe) withdrawalId: string) {
    return this.adminReferralsService.getWithdrawalDetail(withdrawalId);
  }

  @Post('referrals/withdrawals/:withdrawalId/resolve-not-paid')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Libérer les jetons après confirmation définitive de non-paiement FlexPaie, preuve obligatoire' })
  resolveReferralWithdrawalNotPaid(
    @Request() req: AuthenticatedAdminRequest,
    @Param('withdrawalId', ParseUUIDPipe) withdrawalId: string,
    @Body() dto: ResolvePayoutNotPaidDto,
  ) {
    return this.adminReferralsService.resolveWithdrawalNotPaid(req.user.userId, withdrawalId, dto);
  }

  @Post('referrals/withdrawals/:withdrawalId/retry')
  @RequireFinanceOtp('referral_withdrawal_retry')
  @Auth()
  @Roles(UserRole.SUPER_ADMIN)
  @SensitiveThrottle(3, 60000)
  @ApiOperation({ summary: 'Relancer un retrait non reçu, au même numéro et montant, sur preuve de non-exécution' })
  retryReferralWithdrawal(@Request() req: AuthenticatedAdminRequest, @Param('withdrawalId', ParseUUIDPipe) id: string, @Body() dto: RetryPayoutDto) {
    return this.adminReferralsService.retryWithdrawal(req.user.userId, id, dto);
  }

  @Get('users/:userId/details')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({
    summary:
      'Get a full admin view of a user, including trips, bookings, trip requests and payments',
  })
  async getUserDetails(@Param('userId', ParseUUIDPipe) userId: string, @Query() query: AdminUserDetailsQuery) {
    return this.adminService.getUserDetails(userId, query?.view);
  }

  @Get('users/:userId/history/:kind')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  getUserHistory(@Param('userId', ParseUUIDPipe) userId: string,
    @Param('kind', new ParseEnumPipe(AdminUserHistoryKind)) kind: AdminUserHistoryKind,
    @Query() query: HistoryPageQuery) {
    return this.adminService.getUserHistory(userId, kind, query);
  }

  @Get('users/:userId/referrals')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'List direct referrals with account roles and inclusive account creation date filters' })
  getUserReferrals(@Param('userId', ParseUUIDPipe) userId: string, @Query() query: AdminUserReferralsQuery) {
    return this.adminReferralsService.getUserReferrals(userId, query);
  }

  @Get('users/:userId/referrals/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export all direct referrals matching role and account creation dates, without page limits' })
  async exportUserReferrals(@Res({ passthrough: true }) res: Response,
    @Param('userId', ParseUUIDPipe) userId: string, @Query() query: AdminUserReferralsQuery) {
    return this.sendSpreadsheet(res, await this.adminReferralsService.exportUserReferrals(userId, query));
  }

  @Get('users/:userId/financial-summary')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get token wallet, recent movements and current referrer for a user' })
  async getUserFinancialSummary(@Param('userId', ParseUUIDPipe) userId: string) {
    const [wallet, referral] = await Promise.all([
      this.adminService.getUserWallet(userId),
      this.adminReferralsService.getUserReferral(userId),
    ]);
    return { wallet, referral };
  }

  @Get('referrals/candidates')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(60, 60000)
  @ApiOperation({ summary: 'Find active referrers by name, phone, email or user ID' })
  searchReferrers(@Query('search') search?: string) {
    return this.adminReferralsService.searchReferrers(search);
  }

  @Post('users/:userId/referrer')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Attach a first referrer with an audit, without a signup bonus or retroactive rewards' })
  attachUserReferrer(
    @Request() req: AuthenticatedAdminRequest,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AdminAttachReferrerDto,
  ) {
    return this.adminReferralsService.attachReferrer(req.user.userId, userId, dto.referrerUserId, dto.reason);
  }

  @Put('users/:userId/suspend')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000) // 10 requests per minute per IP
  @ApiOperation({ summary: 'Suspend a user' })
  async suspendUser(@Request() req, @Param('userId') userId: string) {
    return this.adminService.suspendUser(userId, req.user.userId);
  }

  @Put('users/:userId/activate')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000) // 10 requests per minute per IP
  @ApiOperation({ summary: 'Activate a user' })
  async activateUser(@Request() req, @Param('userId') userId: string) {
    return this.adminService.activateUser(userId, req.user.userId);
  }

  @Put('users/:userId/deactivate')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Deactivate a user account' })
  async deactivateUser(@Request() req, @Param('userId') userId: string) {
    return this.adminService.suspendUser(userId, req.user.userId);
  }

  @Get('trips')
  @ApiAdminListQuery(['createdAt', 'updatedAt', 'departureDate', 'completedAt', 'status', 'pricePerSeat', 'departureLocation', 'arrivalLocation'])
  @ApiQuery({ name: 'search', required: false, type: String, description: 'Trip ID, route, driver name or phone (max 160 characters)' })
  @ApiQuery({ name: 'status', required: false, enum: ['upcoming', 'ongoing', 'completed', 'cancelled', 'expired', 'all'] })
  @ApiQuery({ name: 'lifecycleStatus', required: false, enum: ['upcoming', 'ongoing', 'completed', 'cancelled', 'expired', 'all'], description: 'Admin display state, applied before pagination. Expired: persisted expiration or upcoming departure older than two hours.' })
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000) // 30 requests per minute per IP
  @ApiOperation({ summary: 'Get all trips (paginated)' })
  async getAllTrips(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
    @Query('lifecycleStatus') lifecycleStatus?: string,
  ) {
    return this.adminService.getAllTrips(page, limit, { search, status, from, to, sort, lifecycleStatus });
  }

  @Get('trips/:tripId/statement')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Trip detail with the gain of each party' })
  getTripStatement(@Param('tripId', ParseUUIDPipe) tripId: string) {
    return this.tripStatementService.getStatement(tripId);
  }

  @Get('trips/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export trips as Excel .xls' })
  async exportTrips(@Res({ passthrough: true }) res: Response) {
    const file = await this.adminService.exportTripsXls();
    return this.sendSpreadsheet(res, file);
  }

  @Put('trips/:tripId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Update a trip as admin' })
  async updateTrip(
    @Request() req,
    @Param('tripId') tripId: string,
    @Body() updateTripDto: UpdateTripDto,
  ) {
    return this.adminService.updateTrip(tripId, req.user.userId, updateTripDto);
  }

  @Put('trips/:tripId/deactivate')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Deactivate/cancel a trip as admin' })
  async deactivateTrip(@Request() req, @Param('tripId') tripId: string) {
    return this.adminService.deactivateTrip(tripId, req.user.userId);
  }

  @Delete('trips/:tripId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Delete a trip as admin' })
  async deleteTrip(@Request() req, @Param('tripId') tripId: string) {
    await this.adminService.deleteTrip(tripId, req.user.userId);
    return { message: "Trajet supprimé avec succès." };
  }

  @Get('bookings')
  @ApiQuery({ name: 'search', required: false, description: 'Passenger name or phone (literal search)', schema: { type: 'string', maxLength: 160 } })
  @ApiAdminListQuery(['createdAt', 'updatedAt', 'status', 'totalPrice', 'numberOfSeats'])
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get all bookings as admin' })
  async getAllBookings(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 10,
    @Query('status') status?: BookingStatus,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
    @Query('search') search?: string,
  ) {
    return this.adminService.getAllBookings(page, limit, status, { from, to, sort }, search);
  }

  @Post('bookings/bulk-status')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(5, 60000)
  @ApiOperation({ summary: 'Change up to 50 booking statuses using normal business checks; returns per-item outcomes' })
  bulkBookings(@Request() req: AuthenticatedAdminRequest, @Body() dto: AdminBulkBookingsDto) {
    return runAdminBulk(dto.ids, id => dto.status === 'accepted'
      ? this.adminService.acceptBooking(id, req.user.userId)
      : dto.status === 'rejected' ? this.adminService.rejectBooking(id, req.user.userId, dto.reason)
      : this.adminService.cancelBooking(id, req.user.userId));
  }

  @Get('bookings/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @ApiQuery({ name: 'search', required: false, description: 'Same passenger search as the list; all matching rows are exported', schema: { type: 'string', maxLength: 160 } })
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export bookings as Excel .xls' })
  async exportBookings(
    @Res({ passthrough: true }) res: Response,
    @Query('status') status?: BookingStatus,
    @Query('search') search?: string,
  ) {
    const file = await this.adminService.exportBookingsXls(status, search);
    return this.sendSpreadsheet(res, file);
  }

  @Put('bookings/:bookingId/accept')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Accept a booking as admin' })
  async acceptBooking(@Request() req, @Param('bookingId') bookingId: string) {
    return this.adminService.acceptBooking(bookingId, req.user.userId);
  }

  @Put('bookings/:bookingId/reject')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Reject a booking as admin' })
  async rejectBooking(
    @Request() req,
    @Param('bookingId') bookingId: string,
    @Body('reason') reason?: string,
  ) {
    return this.adminService.rejectBooking(bookingId, req.user.userId, reason);
  }

  @Put('bookings/:bookingId/cancel')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Retirer une réservation avant embarquement et notifier les deux parties' })
  async cancelBooking(@Request() req: AuthenticatedAdminRequest, @Param('bookingId', ParseUUIDPipe) bookingId: string) {
    return this.adminService.cancelBooking(bookingId, req.user.userId);
  }

  @Get('trip-requests')
  @ApiAdminListQuery(['createdAt', 'updatedAt', 'status', 'departureDateMin', 'departureDateMax', 'maxPricePerSeat'])
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get all trip requests as admin' })
  async getAllTripRequests(
    @Query('page') page: number = 1,
    @Query('limit') limit: number = 50,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sort') sort?: string,
  ) {
    return this.adminService.getAllTripRequests(page, limit, status, { from, to, sort });
  }

  @Get('trip-requests/export')
  @UseInterceptors(ExportConcurrencyInterceptor)
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Export trip requests as Excel .xls' })
  async exportTripRequests(
    @Res({ passthrough: true }) res: Response,
    @Query('status') status?: string,
  ) {
    const file = await this.adminService.exportTripRequestsXls(status);
    return this.sendSpreadsheet(res, file);
  }

  @Get('trip-requests/:tripRequestId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get one trip request as admin' })
  async getTripRequest(@Param('tripRequestId') tripRequestId: string) {
    return this.adminService.getTripRequest(tripRequestId);
  }

  @Put('trip-requests/:tripRequestId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Update a trip request as admin' })
  async updateTripRequest(
    @Request() req,
    @Param('tripRequestId') tripRequestId: string,
    @Body() updateTripRequestDto: UpdateTripRequestDto,
  ) {
    return this.adminService.updateTripRequest(
      tripRequestId,
      req.user.userId,
      updateTripRequestDto,
    );
  }

  @Put('trip-requests/:tripRequestId/deactivate')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Deactivate/cancel a trip request as admin' })
  async deactivateTripRequest(
    @Request() req,
    @Param('tripRequestId') tripRequestId: string,
  ) {
    return this.adminService.deactivateTripRequest(
      tripRequestId,
      req.user.userId,
    );
  }

  @Delete('trip-requests/:tripRequestId')
  @Auth()
  @Roles(UserRole.ADMIN)
  @SensitiveThrottle(10, 60000)
  @ApiOperation({ summary: 'Delete a trip request as admin' })
  async deleteTripRequest(
    @Request() req,
    @Param('tripRequestId') tripRequestId: string,
  ) {
    await this.adminService.deleteTripRequest(tripRequestId, req.user.userId);
    return { message: "Demande de trajet supprimée avec succès." };
  }
}
