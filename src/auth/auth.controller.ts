import {
  Controller,
  Ip,
  Post,
  Get,
  Body,
  Headers,
  Header,
  HttpCode,
  HttpStatus,
  UseInterceptors,
  UploadedFiles,
  UseGuards,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiConsumes,
  ApiBody,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';
import { AuthService, type GoogleAuthProfile } from './auth.service';
import { Auth } from './decorators/auth.decorator';
import { AccountThrottle } from '../common/decorators/account-throttle.decorator';
import { IMAGE_UPLOAD_OPTIONS } from '../common/image-upload-policy';
import {
  RegisterDto,
  LoginDto,
  AdminBootstrapConfirmDto,
  AdminBootstrapSendOtpDto,
  AdminChangePasswordDto,
  AdminLoginDto,
  RefreshTokenDto,
  AuthResponseDto,
  GoogleMobileAuthDto,
  AppleMobileAuthDto,
  PinResetConfirmDto,
  PinResetRequestDto,
  PinResetVerifyOtpDto,
  OAuthExchangeDto,
} from './dto/auth.dto';
import { Public } from '../common/decorators/public.decorator';
import { UserGender, UserRole } from '../users/entities/user.entity';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { SELF_SERVICE_USER_ROLES } from '../users/user-role.policy';
import { OAuthExchangeService } from './oauth-exchange.service';

interface MulterFile {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  destination?: string;
  filename?: string;
  path?: string;
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly oauthExchangeService: OAuthExchangeService,
  ) {}

  @Post('register')
  @Public()
  @SensitiveThrottle(5, 60000) // 5 requests per minute per IP
  @UseInterceptors(
    FileFieldsInterceptor(
      [
        { name: 'profilePicture', maxCount: 1 },
        { name: 'cniImage', maxCount: 1 },
        { name: 'selfieImage', maxCount: 1 },
      ],
      IMAGE_UPLOAD_OPTIONS,
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Register a new user with optional files' })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        phone: { type: 'string', example: '+243900000000' },
        phoneVerificationToken: {
          type: 'string',
          description: 'Preuve à usage unique obtenue via users/phone/verify; liée au numéro de téléphone.',
        },
        referralCode: {
          type: 'string',
          example: 'ZW7K9M2P4Q',
          description: 'Ancien code de parrainage, conserve pour compatibilite',
        },
        referralToken: {
          type: 'string',
          example: 'Z5MJkPNEXwlUzvLTWajEGIzXq3u5PF9W',
          description:
            'Jeton opaque capture automatiquement depuis le lien ChottuLink',
        },
        referralProvider: {
          type: 'string',
          enum: ['chottulink', 'branch'],
          example: 'chottulink',
          description: 'Fournisseur ayant resolu le lien',
        },
        referralReferringLink: {
          type: 'string',
          example: 'https://zwanga.chottu.link/AbCdEf',
          description: "Lien ChottuLink d'origine, conserve pour audit",
        },
        referralCapturedAt: {
          type: 'string',
          format: 'date-time',
          description: "Date de capture de l'attribution ChottuLink",
        },
        pin: {
          type: 'string',
          example: '1234',
          description: 'PIN à 4 chiffres',
        },
        firstName: { type: 'string', example: 'John' },
        lastName: { type: 'string', example: 'Doe' },
        gender: {
          type: 'string',
          enum: Object.values(UserGender),
          example: UserGender.FEMALE,
          nullable: true,
          description: "Sexe choisi par l'utilisateur (optionnel)",
        },
        role: {
          type: 'string',
          enum: [...SELF_SERVICE_USER_ROLES],
          example: UserRole.DRIVER,
          description: "Rôle public de l'utilisateur (driver ou passenger)",
        },
        isDriver: {
          type: 'boolean',
          example: true,
          description: 'Indique si l\’utilisateur souhaite conduire',
        },
        vehicle: {
          type: 'object',
          required: ['type', 'brand', 'model', 'color', 'licensePlate'],
          description:
            'Informations du véhicule (optionnel, conducteurs uniquement)',
          properties: {
            type: {
              type: 'string',
              enum: Object.values(VehicleType),
              example: VehicleType.MOTORCYCLE_TWO_WHEELS,
            },
            brand: { type: 'string', example: 'Toyota' },
            model: { type: 'string', example: 'Corolla' },
            color: { type: 'string', example: 'Noir' },
            licensePlate: { type: 'string', example: 'ABC-1234' },
            photoUrl: { type: 'string', example: 'https://...' },
          },
        },
        profilePicture: {
          type: 'string',
          format: 'binary',
          description: 'Photo de profil (optionnel)',
        },
        cniImage: {
          type: 'string',
          format: 'binary',
          description: "Image de la pièce d'identité (optionnel)",
        },
        selfieImage: {
          type: 'string',
          format: 'binary',
          description: 'Photo selfie pour validation (optionnel)',
        },
      },
    },
  })
  @ApiResponse({ status: 201, type: AuthResponseDto })
  @ApiResponse({ status: 400, description: 'Bad request' })
  async register(
    @Body() registerDto: RegisterDto,
    @UploadedFiles()
    files: {
      profilePicture?: Array<MulterFile>;
      cniImage?: Array<MulterFile>;
      selfieImage?: Array<MulterFile>;
    },
  ) {
    const user = await this.authService.register(registerDto, files);
    return user;
  }

  @Post('login')
  @AccountThrottle()
  @Public()
  @SensitiveThrottle(10, 60000) // 10 requests per minute per IP
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login user with phone number and PIN' })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({ status: 401, description: 'Invalid phone number or PIN' })
  async login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto);
  }

  @Post('pin/reset/request-otp')
  @Public()
  @SensitiveThrottle(3, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send an OTP to reset a forgotten PIN',
    description: 'OTP_PIN_RESET_PROVIDER selects the PIN provider; otherwise OTP_PROVIDER is used. Mobishastra: 6 digits, 15 minutes, 5 attempts. Unknown/ineligible accounts receive the same generic success body.',
  })
  @ApiResponse({
    status: 200,
    description: 'Generic response whether or not the account exists: message and expiresInSeconds (public OTP validity policy in seconds).',
  })
  async requestPinResetOtp(@Body() dto: PinResetRequestDto, @Ip() ip: string) {
    return this.authService.requestPinResetOtp(dto, ip || 'unknown');
  }

  @Post('pin/reset/verify-otp')
  @Public()
  @SensitiveThrottle(5, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify the OTP and issue a one-time reset token' })
  @ApiResponse({ status: 200, description: 'Reset token issued for 5 minutes' })
  @ApiResponse({ status: 400, description: 'Invalid or expired OTP' })
  async verifyPinResetOtp(@Body() dto: PinResetVerifyOtpDto) {
    return this.authService.verifyPinResetOtp(dto);
  }

  @Post('pin/reset')
  @Public()
  @SensitiveThrottle(5, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new PIN with a one-time reset token' })
  @ApiResponse({ status: 200, description: 'PIN reset successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired reset token' })
  async resetPin(@Body() dto: PinResetConfirmDto) {
    return this.authService.resetPin(dto);
  }

  @Post('admin/login')
  @AccountThrottle()
  @Public()
  @SensitiveThrottle(5, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login administrator with phone number and password',
  })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Invalid admin phone number or password',
  })
  async adminLogin(@Body() loginDto: AdminLoginDto) {
    return this.authService.adminLogin(loginDto);
  }

  @Post('admin/password/change')
  @Auth()
  @SensitiveThrottle(5, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Change administrator password' })
  async changeAdminPassword(
    @Req() req: Request,
    @Body() dto: AdminChangePasswordDto,
  ) {
    const user = req.user as { userId: string };
    return this.authService.changeAdminPassword(user.userId, dto);
  }

  @Post('admin/bootstrap/send-otp')
  @Public()
  @SensitiveThrottle(3, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send OTP for the initial super administrator' })
  async sendAdminBootstrapOtp(
    @Body() dto: AdminBootstrapSendOtpDto,
    @Headers('x-admin-bootstrap-secret') bootstrapSecret?: string,
  ) {
    return this.authService.sendAdminBootstrapOtp(dto, bootstrapSecret);
  }

  @Post('admin/bootstrap/confirm')
  @Public()
  @SensitiveThrottle(3, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create the initial super administrator with OTP' })
  async confirmAdminBootstrap(
    @Body() dto: AdminBootstrapConfirmDto,
    @Headers('x-admin-bootstrap-secret') bootstrapSecret?: string,
  ) {
    return this.authService.confirmAdminBootstrap(dto, bootstrapSecret);
  }

  @Post('refresh')
  @Public()
  @SensitiveThrottle(20, 60000) // 20 requests per minute per IP
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Token refreshed successfully' })
  @ApiResponse({ status: 401, description: 'Invalid refresh token' })
  async refresh(@Body() refreshTokenDto: RefreshTokenDto) {
    return this.authService.refreshToken(refreshTokenDto);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Logout user and invalidate refresh token' })
  @ApiResponse({ status: 200, description: 'Logged out successfully' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async logout(@Req() req: Request) {
    const user = req.user as { userId: string };
    return this.authService.logout(user.userId);
  }

  @Post('google/mobile')
  @Public()
  @SensitiveThrottle(20, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Google Sign-In (mobile): idToken + phone -> JWT tokens',
  })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({ status: 401, description: "La connexion avec Google n’a pas pu être vérifiée. Réessayez." })
  async googleMobile(@Body() dto: GoogleMobileAuthDto) {
    return this.authService.googleMobileLogin(
      dto.idToken,
      dto.phone,
      dto.gender,
      dto,
    );
  }

  @Post('apple/mobile')
  @Public()
  @SensitiveThrottle(20, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Apple Sign-In (mobile): identityToken + phone -> JWT tokens',
  })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({ status: 401, description: "La connexion avec Apple n’a pas pu être vérifiée. Réessayez." })
  async appleMobile(@Body() dto: AppleMobileAuthDto) {
    return this.authService.appleMobileLogin(dto);
  }

  @Get('google')
  @Public()
  @UseGuards(AuthGuard('google'))
  @ApiOperation({ summary: 'Initiate Google OAuth authentication' })
  @ApiResponse({ status: 302, description: 'Redirects to Google OAuth' })
  async googleAuth() {
    // Guard redirects to Google
  }

  @Get('google/callback')
  @Public()
  @UseGuards(AuthGuard('google'))
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Google OAuth callback' })
  @ApiResponse({
    status: 302,
    description: 'Redirects with a one-time exchange code, never JWTs',
  })
  @ApiResponse({ status: 401, description: "La connexion a échoué. Veuillez réessayer." })
  async googleAuthCallback(@Req() req: Request, @Res() res: Response) {
    if (!req.user) {
      throw new UnauthorizedException("La connexion a échoué. Veuillez réessayer.");
    }

    const googleProfile = req.user as unknown as GoogleAuthProfile;
    const callbackUrl = this.oauthExchangeService.getFrontendCallbackUrl();
    const authResponse =
      await this.authService.validateGoogleUser(googleProfile);
    const code = await this.oauthExchangeService.createCode(authResponse);
    // Fragments are not sent to the frontend server or in the Referer header.
    callbackUrl.hash = new URLSearchParams({ code }).toString();
    res.redirect(callbackUrl.toString());
  }

  @Post('exchange')
  @Public()
  @SensitiveThrottle(10, 60000)
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Exchange a one-time OAuth code for JWT tokens' })
  @ApiResponse({ status: 200, type: AuthResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Invalid, expired or already consumed code',
  })
  async exchange(@Body() dto: OAuthExchangeDto): Promise<AuthResponseDto> {
    return this.oauthExchangeService.exchange(dto.code);
  }
}
