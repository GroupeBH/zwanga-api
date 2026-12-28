import {
  Injectable,
  UnauthorizedException,
  Logger,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { withDeadline } from '../common/utils/with-deadline';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';
import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey,
} from 'crypto';
import * as bcrypt from 'bcrypt';
import {
  User,
  UserGender,
  UserRole,
  UserStatus,
} from '../users/entities/user.entity';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import {
  RegisterDto,
  LoginDto,
  RefreshTokenDto,
  AuthResponseDto,
  AppleMobileAuthDto,
  AdminBootstrapConfirmDto,
  AdminBootstrapSendOtpDto,
  AdminChangePasswordDto,
  AdminLoginDto,
  GoogleMobileAuthDto,
  PinResetConfirmDto,
  PinResetRequestDto,
  PinResetVerifyOtpDto,
} from './dto/auth.dto';
import { FileUploadService } from '../common/services/file-upload.service';
import { VehiclesService } from '../vehicles/vehicles.service';
import { ReferralsService } from '../referrals/referrals.service';
import {
  assertSelfServiceUserRole,
  isBackOfficeRole,
  isSelfServiceUserRole,
  resolveSelfServiceDriverState,
} from '../users/user-role.policy';
import { OtpService } from '../otp/otp.service';
import { isPrivateDeliveryError } from '../otp/public-otp.policy';
import { resolveDriverCategory } from '../users/driver-category';
import { provisionAdminAccount } from '../admin/admin-account.provisioning';
import { normalizeLegalName } from '../users/legal-identity.util';
import { assertProfileNames } from '../users/profile-name/profile-name.policy';
import { RedisService } from '../common/services/redis.service';
import { matchesStoredToken, tokenFingerprint } from './token-fingerprint';
import { rethrowSessionError } from './session-error';
import { protectAdminPasswordChange, protectPasswordLogin } from './login-attempt';
import { resetRecoveredLoginProtection } from './login-recovery';
import { verifyStoredPassword } from './password-verification';
import {
  AuthenticatedCredential,
  authenticatedSessionWhere,
  authenticationChanged,
  implicitOAuthLinkRefused,
} from './authenticated-session';
import { assertPhoneNotDeleted, blockedRegistrationPhone } from '../users/deleted-phone.policy';
import { openRefreshReceipt, REFRESH_RECOVERY_SECONDS, sealRefreshReceipt } from './refresh-recovery';
import {
  accountReservesPhone,
  saveRegistrationWithPhone,
} from '../users/registration-phone.policy';

import {
  accountPhoneWhere,
  authAccountPhoneWhere,
  canonicalAccountPhone,
} from '../users/phone-identity';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_PUBLIC_KEYS_URL = 'https://appleid.apple.com/auth/keys';
const APPLE_KEYS_CACHE_MS = 6 * 60 * 60 * 1000;
const TOKEN_CLOCK_TOLERANCE_SECONDS = 300;
const PIN_RESET_TOKEN_TTL_SECONDS = 5 * 60;
const PIN_RESET_REDIS_TIMEOUT_MS = 2000;
const PIN_RESET_KEY_PREFIX = 'auth:pin-reset:';
const PIN_RESET_OTP_KEY_PREFIX = 'auth:pin-reset-otp:';
const PIN_RESET_OTP_PENDING_VALUE = 'pending';
const PIN_RESET_GENERIC_MESSAGE =
  'Si ce compte peut être réinitialisé, vous recevrez un code par SMS.';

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

interface AppleJwk extends JsonWebKey {
  kid: string;
  kty: string;
  use?: string;
  alg?: string;
}

interface AppleJwksResponse {
  keys: AppleJwk[];
}

interface AppleJwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface AppleIdTokenPayload {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  iat?: number;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  nonce?: string;
}

interface AppleAuthProfile {
  appleId: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  emailVerified: boolean;
}

export interface GoogleAuthProfile {
  googleId: string;
  email: string;
  firstName: string;
  lastName: string;
  profilePicture: string | null;
  emailVerified?: boolean;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly googleClient: OAuth2Client;
  private applePublicKeys: AppleJwk[] = [];
  private applePublicKeysExpiresAt = 0;
  private applePublicKeysRequest?: Promise<AppleJwk[]>;

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(KycDocument)
    private kycDocumentRepository: Repository<KycDocument>,
    private jwtService: JwtService,
    private configService: ConfigService,
    private fileUploadService: FileUploadService,
    private vehiclesService: VehiclesService,
    private referralsService: ReferralsService,
    private otpService: OtpService,
    private redisService: RedisService,
  ) {
    this.googleClient = new OAuth2Client();
  }

  async register(
    registerDto: RegisterDto,
    files?: {
      profilePicture?: Array<MulterFile>;
      cniImage?: Array<MulterFile>;
      selfieImage?: Array<MulterFile>;
    },
  ): Promise<AuthResponseDto> {
    const {
      phone: requestedPhone,
      pin,
      firstName,
      lastName,
      gender,
      role,
      isDriver,
      vehicle,
      referralCode,
      referralToken,
      referralProvider,
      referralReferringLink,
      referralCapturedAt,
    } = registerDto;
    const phone = canonicalAccountPhone(requestedPhone);
    assertSelfServiceUserRole(role);
    const legalFirstName = normalizeLegalName(firstName);
    const legalLastName = normalizeLegalName(lastName);
    assertProfileNames(legalFirstName, legalLastName);

    const referralAttribution = {
      referralCode,
      referralToken,
      referralProvider,
      referralReferringLink,
      referralCapturedAt,
    };
    const driverState = resolveSelfServiceDriverState({
      role,
      isDriver,
      hasVehicle: Boolean(vehicle),
    });
    const driverCategory = resolveDriverCategory(registerDto.driverCategory, role === UserRole.DRIVER);

    await assertPhoneNotDeleted(this.userRepository.manager, phone);
    // Check if user already exists
    const existingUser = await this.userRepository.findOne({
      where: [{ phone: accountPhoneWhere(phone, false) }],
    });

    if (accountReservesPhone(existingUser)) {
      // Preserve the historical status/message for released clients; newer
      // clients can offer login/PIN recovery using this stable business code.
      throw new UnauthorizedException({
        code: 'PHONE_ALREADY_REGISTERED',
        message: 'Ce numéro de téléphone existe déjà',
      });
    }

    if (existingUser) throw blockedRegistrationPhone();

    await this.referralsService.assertReferralAttribution(referralAttribution);

    const isPhoneVerified = await this.registrationPhoneVerified(
      phone,
      registerDto.phoneVerificationToken,
    );

    // Hash the PIN
    const saltRounds = 10;
    const hashedPin = await bcrypt.hash(pin, saltRounds);

    // Handle file uploads
    let profilePicturePath: string | null = null;
    let cniImagePath: string | null = null;
    let selfieImagePath: string | null = null;

    if (files) {
      // Save profile picture
      if (files.profilePicture && files.profilePicture.length > 0) {
        profilePicturePath = await this.fileUploadService.saveFile(
          files.profilePicture[0],
          'profiles',
        );
      }

      // Save CNI image
      if (files.cniImage && files.cniImage.length > 0) {
        cniImagePath = await this.fileUploadService.saveFile(
          files.cniImage[0],
          'kyc',
        );
      }

      // Save selfie image
      if (files.selfieImage && files.selfieImage.length > 0) {
        selfieImagePath = await this.fileUploadService.saveFile(
          files.selfieImage[0],
          'kyc',
        );
      }
    }

    // Create user
    const userData: Partial<User> = {
      phone,
      password: hashedPin, // Store hashed PIN
      firstName: legalFirstName,
      lastName: legalLastName,
      gender: gender ?? null,
      role: driverState.role,
      driverCategory,
      isDriver: driverState.isDriver,
      driverOnboardingRequestedAt: role === UserRole.DRIVER ? new Date() : null,
      status: UserStatus.PENDING_KYC,
      // Never trust a client-supplied verified flag or another person's OTP.
      isPhoneVerified,
    };

    if (profilePicturePath) {
      userData.profilePicture = profilePicturePath;
    }

    const user = this.userRepository.create(userData);
    let tokens!: { accessToken: string; refreshToken: string };
    let afterCommit: (() => Promise<void>) | undefined;
    try {
      await saveRegistrationWithPhone(this.userRepository, user, async (savedUser, manager) => {
        afterCommit = await this.referralsService.registerUserInTransaction(manager, savedUser.id, referralAttribution);
        if (vehicle && role === UserRole.DRIVER) {
          await this.vehiclesService.createForRegistration(manager, savedUser, vehicle);
        }
        if (cniImagePath || selfieImagePath) {
          const documents = manager.getRepository(KycDocument);
          await documents.save(documents.create({
            userId: savedUser.id, status: KycStatus.PENDING,
            ...(cniImagePath ? { cniFrontUrl: cniImagePath } : {}),
            ...(selfieImagePath ? { selfieUrl: selfieImagePath } : {}),
          }));
        }
        tokens = await this.generateTokens(savedUser, manager);
      });
    } catch (error) {
      // These are only the files created for this failed attempt, never existing assets.
      await Promise.allSettled([profilePicturePath, cniImagePath, selfieImagePath]
        .filter((path): path is string => Boolean(path))
        .map(path => this.fileUploadService.deleteFile(path)));
      throw error;
    }
    await afterCommit?.();

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      // user: {
      //   id: savedUser.id,
      //   email: savedUser.email || savedUser.phone,
      //   firstName: savedUser.firstName,
      //   lastName: savedUser.lastName,
      //   role: savedUser.role,
      // },
    };
  }

  async validateUser(phone: string, pin: string, fallbackCost: 10 | 12 = 10): Promise<User | null> {
    const user = await this.userRepository.findOne({ where: { phone: authAccountPhoneWhere(phone) },
      select: ['id', 'password'] });

    const valid = await verifyStoredPassword(pin, user?.password, fallbackCost);
    return valid && user ? user : null;
  }

  private assertUserCanAuthenticate(user: User): void {
    if (user.status === UserStatus.SUSPENDED) {
      throw new UnauthorizedException('Compte suspendu');
    }

    if (user.status === UserStatus.INACTIVE || !user.isActive) {
      throw new UnauthorizedException('Compte désactivé');
    }
  }

  async login(loginDto: LoginDto) {
    const { user, validatedUser } = await protectPasswordLogin(this.redisService, loginDto.phone, async phone => {
      const user = await this.userRepository.findOne({
        where: { phone: authAccountPhoneWhere(phone) },
      });
      const validatedUser = await this.validateUser(phone, loginDto.pin);
      // Same credential work and public error for unknown, suspended, inactive
      // and invalid-credential accounts. Status never bypasses verification.
      if (!user || !validatedUser || validatedUser.id !== user.id || !user.isActive ||
          user.status === UserStatus.SUSPENDED || user.status === UserStatus.INACTIVE) {
        throw new UnauthorizedException('Numéro de téléphone ou code PIN invalide');
      }
      return { user, validatedUser };
    });

    const tokens = await this.generateTokens(user, undefined, {
      password: validatedUser.password,
    });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      // user: {
      //   id: user.id,
      //   email: user.email || user.phone,
      //   firstName: user.firstName,
      //   lastName: user.lastName,
      //   role: user.role,
      // },
    };
  }

  async requestPinResetOtp(
    dto: PinResetRequestDto,
    clientIp?: string,
  ): Promise<{ message: string; expiresInSeconds: number }> {
    if (clientIp) await this.otpService.reservePublicRequest(canonicalAccountPhone(dto.phone), clientIp);
    const response = {
      message: PIN_RESET_GENERIC_MESSAGE,
      expiresInSeconds: this.otpService.validitySeconds('pin_reset'),
    };
    const user = await this.userRepository.findOne({
      where: { phone: authAccountPhoneWhere(dto.phone) },
    });

    // Return the same response for unknown or ineligible accounts to avoid
    // exposing which phone numbers are registered.
    if (!this.canUseSelfServicePinReset(user)) {
      return response;
    }

    let delivery;
    try {
      delivery = await this.otpService.sendOtp(canonicalAccountPhone(user.phone), 'pin_reset');
    } catch (error) {
      if (isPrivateDeliveryError(error)) return response;
      throw error;
    }
    await this.redisService.set(
      this.getPinResetOtpKey(user.id),
      PIN_RESET_OTP_PENDING_VALUE,
      delivery.expiresInSeconds ?? PIN_RESET_TOKEN_TTL_SECONDS,
    );

    return response;
  }

  async verifyPinResetOtp(dto: PinResetVerifyOtpDto): Promise<{
    resetToken: string;
    expiresInSeconds: number;
  }> {
    const user = await this.userRepository.findOne({
      where: { phone: authAccountPhoneWhere(dto.phone) },
    });

    if (!this.canUseSelfServicePinReset(user)) {
      throw new BadRequestException('Code OTP invalide ou expiré');
    }

    const pendingOtp = await this.redisService.get<string>(
      this.getPinResetOtpKey(user.id),
    );
    if (pendingOtp !== PIN_RESET_OTP_PENDING_VALUE) {
      throw new BadRequestException('Code OTP invalide ou expiré');
    }

    const verification = await this.otpService.verifyOtp(
      canonicalAccountPhone(user.phone),
      dto.otp,
      'pin_reset',
    );

    if (!verification.valid) {
      throw new BadRequestException('Code OTP invalide ou expiré');
    }

    const otpConsumed = await this.redisService.consumeIfValueMatches(
      this.getPinResetOtpKey(user.id),
      PIN_RESET_OTP_PENDING_VALUE,
    );
    if (!otpConsumed) {
      throw new BadRequestException('Code OTP invalide ou expiré');
    }

    // A successful SMS challenge also proves ownership of this account phone.
    // Persist that fact independently of Redis expiry or the next app session.
    // Never validate a number/account changed while the provider was responding.
    const phoneVerified = await this.userRepository.update(
      {
        id: user.id,
        phone: user.phone,
        role: user.role,
        status: user.status,
        isActive: true,
      },
      { isPhoneVerified: true },
    );
    if (phoneVerified.affected !== 1) {
      throw new BadRequestException('Le compte a changé. Demandez un nouveau code.');
    }

    const resetToken = `${user.id}.${randomBytes(32).toString('base64url')}`;
    await this.redisService.set(
      this.getPinResetKey(user.id),
      this.hashPinResetToken(resetToken),
      PIN_RESET_TOKEN_TTL_SECONDS,
    );

    this.logger.log(`PIN reset OTP verified for user ${user.id}`);

    return {
      resetToken,
      expiresInSeconds: PIN_RESET_TOKEN_TTL_SECONDS,
    };
  }

  async resetPin(dto: PinResetConfirmDto): Promise<{ message: string }> {
    const userId = this.getUserIdFromPinResetToken(dto.resetToken);
    if (!userId) {
      throw new BadRequestException(
        'Jeton de réinitialisation invalide ou expiré',
      );
    }

    const key = this.getPinResetKey(userId);
    const tokenHash = this.hashPinResetToken(dto.resetToken);
    // Reject invalid proofs before bcrypt, without consuming their five-minute TTL.
    if (
      (await this.withPinResetRedisDeadline(
        this.redisService.get<string>(key),
      )) !== tokenHash
    ) {
      throw new BadRequestException(
        'Jeton de réinitialisation invalide ou expiré',
      );
    }

    const password = await bcrypt.hash(dto.newPin, 10);
    await this.userRepository.manager.transaction(async (manager) => {
      await manager.query("SET LOCAL lock_timeout = '3s'");
      await manager.query("SET LOCAL statement_timeout = '5s'");
      // Serialize confirmations, then recheck Redis: an older proof may have
      // expired or been replaced while hashing/waiting for the user row.
      const user = await manager.findOne(User, {
        where: { id: userId },
        select: {
          id: true,
          phone: true,
          role: true,
          status: true,
          isActive: true,
          lastPinResetTokenHash: true,
        },
        lock: { mode: 'for_no_key_update' },
      });
      if (
        !this.canUseSelfServicePinReset(user) ||
        user.lastPinResetTokenHash === tokenHash ||
        (await this.withPinResetRedisDeadline(
          this.redisService.get<string>(key),
        )) !== tokenHash
      ) {
        throw new BadRequestException(
          'Jeton de réinitialisation invalide ou expiré',
        );
      }
      await manager.update(User, userId, {
        password,
        refreshToken: null,
        accessToken: null,
        googleId: null,
        appleId: null,
        lastPinResetTokenHash: tokenHash,
      });
      // A verified recovery must restore login, not leave yesterday's lockout.
      // Bound Redis work while the row is locked; failure rolls back the PIN
      // and replay marker so the same unexpired proof can be retried safely.
      await this.withPinResetRedisDeadline(
        resetRecoveredLoginProtection(this.redisService, user.phone),
      );
    });

    // PostgreSQL is the replay authority. A rollback leaves the proof usable;
    // successful COMMIT remains non-replayable even if Redis cleanup fails.
    // Compare-and-delete must not erase a newer proof issued in the meantime.
    try {
      await this.withPinResetRedisDeadline(
        this.redisService.consumeIfValueMatches(key, tokenHash),
      );
    } catch {
      this.logger.warn(
        'PIN reset committed; Redis proof cleanup deferred to TTL',
      );
    }
    this.logger.log(`PIN reset completed for user ${userId}`);

    return {
      message:
        'Code PIN réinitialisé. Les sessions et les anciennes connexions Google/Apple ont été révoquées. Reconnectez-vous avec votre numéro et votre PIN.',
    };
  }

  private canUseSelfServicePinReset(user: User | null): user is User {
    return Boolean(
      user &&
      !isBackOfficeRole(user.role) &&
      user.isActive &&
      user.status !== UserStatus.SUSPENDED &&
      user.status !== UserStatus.INACTIVE,
    );
  }

  /** Never hold a user row lock indefinitely during a Redis reconnect/outage. */
  private async withPinResetRedisDeadline<T>(operation: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new ServiceUnavailableException(
              'Réinitialisation temporairement indisponible. Réessayez dans un instant.',
            )),
            PIN_RESET_REDIS_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private getPinResetKey(userId: string): string {
    return `${PIN_RESET_KEY_PREFIX}${userId}`;
  }

  private getPinResetOtpKey(userId: string): string {
    return `${PIN_RESET_OTP_KEY_PREFIX}${userId}`;
  }

  private hashPinResetToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private getUserIdFromPinResetToken(token: string): string | null {
    const parts = token.split('.');
    if (
      parts.length !== 2 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        parts[0],
      ) ||
      !/^[A-Za-z0-9_-]{43}$/.test(parts[1])
    ) {
      return null;
    }

    return parts[0];
  }

  async adminLogin(loginDto: AdminLoginDto): Promise<AuthResponseDto> {
    const { user, validatedUser } = await protectPasswordLogin(this.redisService, loginDto.phone, async phone => {
      const user = await this.userRepository.findOne({
        where: { phone: authAccountPhoneWhere(phone) },
      });
      const password = loginDto.password ?? loginDto.pin;
      const validatedUser = await this.validateUser(phone, password ?? '', 12);
      if (!user || !password || !validatedUser || validatedUser.id !== user.id ||
          !user.isActive || user.status === UserStatus.SUSPENDED ||
          user.status === UserStatus.INACTIVE || !isBackOfficeRole(user.role)) {
        throw new UnauthorizedException('Numéro de téléphone ou mot de passe invalide');
      }
      return { user, validatedUser };
    });

    const tokens = await this.generateTokens(user, undefined, {
      password: validatedUser.password,
    });
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      passwordChangeRequired: user.passwordChangeRequired,
    };
  }

  async changeAdminPassword(
    userId: string,
    dto: AdminChangePasswordDto,
  ): Promise<{ message: string; passwordChangeRequired: boolean }> {
    const user = await this.userRepository.findOne({ where: { id: userId },
      select: ['id', 'phone', 'password', 'role', 'status', 'isActive', 'passwordChangeRequired'] });
    if (!user) {
      throw new UnauthorizedException('Utilisateur non trouvé');
    }

    this.assertUserCanAuthenticate(user);

    if (!isBackOfficeRole(user.role)) {
      throw new UnauthorizedException(
        "Ce compte n'a pas accès à l'interface admin",
      );
    }

    if (!user.password) {
      throw new BadRequestException(
        'Aucun mot de passe administrateur défini pour ce compte',
      );
    }

    // A stolen session must not turn this endpoint into an unbounded old-PIN
    // oracle. No SQL lock or mutation until the shared verifier has completed.
    await protectAdminPasswordChange(this.redisService, user, async () => {
      if (!await verifyStoredPassword(dto.currentPassword, user.password, 12)) {
        throw new UnauthorizedException('Mot de passe actuel invalide');
      }
    });

    const samePassword = await bcrypt.compare(dto.newPassword, user.password);
    if (samePassword) {
      throw new BadRequestException(
        "Le nouveau mot de passe doit être différent de l'ancien",
      );
    }

    const password = await bcrypt.hash(dto.newPassword, 12);
    // Compare-and-swap: a concurrent reset/demotion cannot be overwritten.
    const changed = await this.userRepository.update(
      {
        id: user.id,
        password: user.password,
        phone: user.phone ?? IsNull(),
        role: user.role,
        status: user.status,
        isActive: user.isActive,
      },
      {
        password,
        passwordChangeRequired: false,
        accessToken: null,
        refreshToken: null,
      },
    );
    if (changed.affected !== 1) {
      throw new UnauthorizedException(
        'Le compte a changé. Reconnectez-vous avant de réessayer.',
      );
    }

    return {
      message: 'Mot de passe administrateur modifié avec succès',
      passwordChangeRequired: false,
    };
  }

  async sendAdminBootstrapOtp(
    dto: AdminBootstrapSendOtpDto,
    bootstrapSecret?: string,
  ): Promise<{ message: string }> {
    this.assertAdminBootstrapSecret(bootstrapSecret);
    await this.assertAdminBootstrapIsAvailable();
    this.assertAdminBootstrapPhone(dto.phone);

    await this.otpService.sendOtp(
      this.getConfiguredAdminBootstrapPhone(),
      'admin_bootstrap',
    );

    return {
      message: 'Code OTP de bootstrap envoyé au numéro super administrateur',
    };
  }

  async confirmAdminBootstrap(
    dto: AdminBootstrapConfirmDto,
    bootstrapSecret?: string,
  ): Promise<{
    message: string;
    admin: {
      id: string;
      phone: string;
      firstName: string;
      lastName: string;
      role: UserRole;
      passwordChangeRequired: boolean;
      isPhoneVerified: boolean;
    };
  }> {
    this.assertAdminBootstrapSecret(bootstrapSecret);
    await this.assertAdminBootstrapIsAvailable();
    this.assertAdminBootstrapPhone(dto.phone);

    const phone = this.getConfiguredAdminBootstrapPhone();
    const verificationResult = await this.otpService.verifyOtp(
      phone,
      dto.otp,
      'admin_bootstrap',
    );

    if (!verificationResult.valid) {
      throw new BadRequestException('Code OTP invalide ou expiré');
    }

    const configuredPassword = this.configService.get<string>(
      'ADMIN_BOOTSTRAP_DEFAULT_PASSWORD',
    );
    const password = dto.password ?? configuredPassword;
    if (!password || password.length < 8 || password.length > 128) {
      throw new BadRequestException(
        'Mot de passe de bootstrap absent ou invalide',
      );
    }

    const admin = await this.userRepository.manager.transaction(
      async (manager) => {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtext('zwanga_admin_bootstrap'))`,
        );

        const existingSuperAdmins = await manager.getRepository(User).count({
          where: { role: UserRole.SUPER_ADMIN },
        });
        if (existingSuperAdmins > 0) {
          throw new BadRequestException(
            'Le super administrateur initial existe déjà',
          );
        }

        return provisionAdminAccount(manager.getRepository(User), {
          phone,
          firstName:
            dto.firstName ||
            this.configService.get<string>('ADMIN_BOOTSTRAP_FIRST_NAME') ||
            'Buania',
          lastName:
            dto.lastName ||
            this.configService.get<string>('ADMIN_BOOTSTRAP_LAST_NAME') ||
            'Superadmin',
          password,
          role: UserRole.SUPER_ADMIN,
          isPhoneVerified: true,
          passwordChangeRequired: true,
          existingAccountStrategy: 'promote_self_service',
          lockExistingAccount: true,
        });
      },
    );

    return {
      message: 'Super administrateur initial créé avec succès',
      admin: {
        id: admin.id,
        phone: admin.phone,
        firstName: admin.firstName,
        lastName: admin.lastName,
        role: admin.role,
        passwordChangeRequired: admin.passwordChangeRequired,
        isPhoneVerified: admin.isPhoneVerified,
      },
    };
  }

  async refreshToken(refreshTokenDto: RefreshTokenDto) {
    try {
      const payload = await this.jwtService.verifyAsync(
        refreshTokenDto.refreshToken,
        {
          secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
        },
      );

      const user = await this.userRepository.findOne({
        where: { id: payload.sub },
        select: ['id', 'phone', 'role', 'status', 'isActive', 'refreshToken', 'accessToken'],
      });

      if (refreshTokenDto.requestId && user) {
        return await this.refreshRecoverably(user, refreshTokenDto.refreshToken, refreshTokenDto.requestId);
      }

      if (!user || !matchesStoredToken(user.refreshToken, refreshTokenDto.refreshToken)) {
        throw new UnauthorizedException('Token de rafraîchissement invalide');
      }

      this.assertUserCanAuthenticate(user);

      const tokens = await this.signTokens(user);
      // Compare-and-swap: a concurrent logout, PIN reset, rotation or account
      // restriction must win over this stale snapshot. Never revive its session.
      const rotated = await this.userRepository.update(
        { id: user.id, refreshToken: user.refreshToken!, isActive: true,
          status: user.status, role: user.role },
        { accessToken: tokenFingerprint(tokens.accessToken),
          refreshToken: tokenFingerprint(tokens.refreshToken) },
      );
      if (rotated.affected !== 1) {
        throw new UnauthorizedException('Token de rafraîchissement invalide');
      }
      return tokens;
    } catch (error) {
      rethrowSessionError(error);
    }
  }

  private async refreshRecoverably(user: User, oldToken: string, requestId: string) {
    this.assertUserCanAuthenticate(user);
    type Receipt = { requestId: string; userId: string; role: UserRole; status: UserStatus;
      expiresAt: number; tokens: { accessToken: string; refreshToken: string } };
    const key = `auth:refresh-recovery:${tokenFingerprint(oldToken)}`;
    const secret = this.configService.get<string>('JWT_REFRESH_SECRET')!;
    let sealed = await this.redisService.get<string>(key);
    if (!sealed) {
      if (!matchesStoredToken(user.refreshToken, oldToken)) throw new UnauthorizedException();
      const receipt: Receipt = { requestId, userId: user.id, role: user.role, status: user.status,
        expiresAt: Date.now() + REFRESH_RECOVERY_SECONDS * 1000, tokens: await this.signTokens(user) };
      const proposed = sealRefreshReceipt(receipt, secret);
      // Persist before rotation: a crash cannot commit a rotation without its receipt.
      const claimed = await this.redisService.compareAndSet(key, null, proposed, REFRESH_RECOVERY_SECONDS);
      sealed = claimed ? proposed : await this.redisService.get<string>(key);
      if (!sealed) throw new ServiceUnavailableException('Renouvellement temporairement indisponible. Réessayez.');
    }
    const receipt = openRefreshReceipt<Receipt>(sealed, secret);
    if (receipt.requestId !== requestId) {
      if (matchesStoredToken(user.refreshToken, oldToken)) throw new ServiceUnavailableException('Renouvellement déjà en cours.');
      throw new UnauthorizedException();
    }
    const currentMatches = (current: User) => current.isActive && current.id === receipt.userId &&
      current.role === receipt.role && current.status === receipt.status && receipt.expiresAt > Date.now() &&
      matchesStoredToken(current.refreshToken, receipt.tokens.refreshToken) &&
      matchesStoredToken(current.accessToken, receipt.tokens.accessToken);
    if (currentMatches(user)) return receipt.tokens;
    if (receipt.userId !== user.id || receipt.role !== user.role || receipt.status !== user.status ||
        receipt.expiresAt <= Date.now() || !matchesStoredToken(user.refreshToken, oldToken)) {
      throw new UnauthorizedException();
    }
    const rotated = await this.userRepository.update(
      { id: user.id, refreshToken: user.refreshToken!, isActive: true, role: user.role, status: user.status },
      { accessToken: tokenFingerprint(receipt.tokens.accessToken), refreshToken: tokenFingerprint(receipt.tokens.refreshToken) },
    );
    if (rotated.affected === 1) return receipt.tokens;
    const current = await this.userRepository.findOne({ where: { id: user.id },
      select: ['id', 'role', 'status', 'isActive', 'refreshToken', 'accessToken'] });
    if (current && currentMatches(current)) return receipt.tokens;
    throw new UnauthorizedException(); // Logout/PIN reset/account changes always win.
  }

  /**
   * Logout user by invalidating the refresh token
   * This ensures the refresh token cannot be reused
   */
  async logout(userId: string): Promise<{ message: string }> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('Utilisateur non trouvé');
    }

    // Invalidate the refresh token by setting it to null
    user.refreshToken = null;
    user.accessToken = null;
    await this.userRepository.update(user.id, {
      refreshToken: null,
      accessToken: null,
      fcmToken: null,
    });

    this.logger.log(`User ${userId} logged out successfully`);

    return { message: 'Déconnexion réussie' };
  }

  private async assertAdminBootstrapIsAvailable(): Promise<void> {
    const existingSuperAdmins = await this.userRepository.count({
      where: { role: UserRole.SUPER_ADMIN },
    });

    if (existingSuperAdmins > 0) {
      throw new BadRequestException(
        'Le super administrateur initial existe déjà',
      );
    }
  }

  private assertAdminBootstrapSecret(receivedSecret?: string): void {
    const configuredSecret = this.configService
      .get<string>('ADMIN_BOOTSTRAP_SECRET')
      ?.trim();

    if (!configuredSecret) {
      throw new UnauthorizedException(
        "Le bootstrap super administrateur n'est pas configuré",
      );
    }

    if (!this.safeEquals(configuredSecret, receivedSecret?.trim() ?? '')) {
      throw new UnauthorizedException('Clé de bootstrap invalide');
    }
  }

  private safeEquals(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);

    if (leftBuffer.length !== rightBuffer.length) {
      return false;
    }

    return timingSafeEqual(leftBuffer, rightBuffer);
  }

  private assertAdminBootstrapPhone(phone: string): void {
    if (
      this.normalizePhoneForIdentity(phone) !==
      this.getConfiguredAdminBootstrapPhone()
    ) {
      throw new UnauthorizedException(
        'Numéro non autorisé pour le bootstrap super administrateur',
      );
    }
  }

  private getConfiguredAdminBootstrapPhone(): string {
    const configuredPhone = this.configService
      .get<string>('ADMIN_BOOTSTRAP_PHONE')
      ?.trim();

    if (!configuredPhone) {
      throw new UnauthorizedException(
        "Le numéro de bootstrap super administrateur n'est pas configuré",
      );
    }

    return this.normalizePhoneForIdentity(configuredPhone);
  }

  private normalizePhoneForIdentity(phone: string): string {
    return canonicalAccountPhone(phone);
  }

  private getGoogleAudiences(): string[] {
    const raw =
      this.configService.get<string>('GOOGLE_MOBILE_CLIENT_IDS') ||
      this.configService.get<string>('GOOGLE_CLIENT_ID') ||
      '';

    return raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  private async verifyGoogleIdToken(idToken: string) {
    const audience = this.getGoogleAudiences();
    if (audience.length === 0) {
      this.logger.error('Missing GOOGLE_MOBILE_CLIENT_IDS / GOOGLE_CLIENT_ID');
      throw new UnauthorizedException(
        'La connexion avec Google est temporairement indisponible.',
      );
    }

    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken,
        audience,
      });
      const payload = ticket.getPayload();
      if (!payload || !payload.sub || !payload.email) {
        throw new UnauthorizedException(
          'La réponse de connexion Google est invalide. Relancez la connexion.',
        );
      }

      return {
        googleId: payload.sub,
        email: payload.email,
        firstName: payload.given_name ?? '',
        lastName: payload.family_name ?? '',
        profilePicture: payload.picture ?? null,
        emailVerified: payload.email_verified ?? false,
      };
    } catch (e) {
      throw new UnauthorizedException(
        'La connexion avec Google n’a pas pu être vérifiée. Réessayez.',
      );
    }
  }

  async googleMobileLogin(
    idToken: string,
    phone?: string,
    gender?: UserGender | null,
    signupOptions?: Pick<
      GoogleMobileAuthDto,
      | 'role'
      | 'driverCategory'
      | 'phoneVerificationToken'
      | 'isDriver'
      | 'vehicle'
      | 'firstName'
      | 'lastName'
      | 'referralCode'
      | 'referralToken'
      | 'referralProvider'
      | 'referralReferringLink'
      | 'referralCapturedAt'
    >,
  ): Promise<AuthResponseDto> {
    const googleProfile = await this.verifyGoogleIdToken(idToken);
    // Reuse existing linking/creation logic
    return this.validateGoogleUser(
      {
        googleId: googleProfile.googleId,
        email: googleProfile.email,
        firstName: googleProfile.firstName,
        lastName: googleProfile.lastName,
        profilePicture: googleProfile.profilePicture,
        emailVerified: googleProfile.emailVerified,
      },
      phone,
      gender,
      signupOptions,
    );
  }

  async validateGoogleUser(
    googleProfile: GoogleAuthProfile,
    phone?: string,
    gender?: UserGender | null,
    signupOptions?: Pick<
      GoogleMobileAuthDto,
      | 'role'
      | 'driverCategory'
      | 'phoneVerificationToken'
      | 'isDriver'
      | 'vehicle'
      | 'firstName'
      | 'lastName'
      | 'referralCode'
      | 'referralToken'
      | 'referralProvider'
      | 'referralReferringLink'
      | 'referralCapturedAt'
    >,
  ): Promise<AuthResponseDto> {
    const { googleId, email, firstName, lastName, profilePicture } =
      googleProfile;
    // TypeORM can ignore an undefined predicate: never query a provider/email
    // identity until it is present. Existing subject-only logins remain valid.
    if (typeof googleId !== 'string' || !googleId.trim()) {
      throw new UnauthorizedException('Identité Google invalide. Relancez la connexion.');
    }
    if (phone) phone = canonicalAccountPhone(phone);

    // Check if user exists with this Google ID
    let user = await this.userRepository.findOne({
      where: { googleId },
    });

    // LOGIN Google (déjà inscrit) : on ne requiert pas phone
    if (user) {
      this.assertOAuthUserCanAuthenticate(user);

      const tokens = await this.generateTokens(user, undefined, { googleId });
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      };
    }

    if (!user) {
      // Check if user exists with this email
      if (typeof email !== 'string' || !email.trim()) {
        throw new UnauthorizedException('L’adresse email Google est requise pour ce compte.');
      }
      user = await this.userRepository.findOne({
        where: { email },
      });

      if (user) {
        this.assertOAuthUserCanAuthenticate(user);
        // Even a provider-verified email can belong to the attacker who
        // pre-registered the victim's phone before a PIN recovery.
        throw implicitOAuthLinkRefused();
      } else {
        if (googleProfile.emailVerified !== true) {
          throw new UnauthorizedException('L’adresse email Google doit être vérifiée par Google.');
        }
        // Create new user with Google account
        if (!phone) {
          throw new UnauthorizedException(
            'Le numéro de téléphone est requis pour la première inscription Google',
          );
        }

        await assertPhoneNotDeleted(this.userRepository.manager, phone);
        // Ensure phone is not already used
        const phoneOwner = await this.userRepository.findOne({
          where: { phone: accountPhoneWhere(phone, false) },
        });
        if (accountReservesPhone(phoneOwner)) {
          throw new UnauthorizedException(
            'Ce numéro de téléphone est déjà utilisé',
          );
        }
        if (phoneOwner) throw blockedRegistrationPhone();

        const role = signupOptions?.role ?? UserRole.PASSENGER;
        assertSelfServiceUserRole(role);

        const vehicle = signupOptions?.vehicle;
        const driverState = resolveSelfServiceDriverState({
          role,
          isDriver: signupOptions?.isDriver,
          hasVehicle: Boolean(vehicle),
        });
        const legalFirstName = normalizeLegalName(
          signupOptions?.firstName || firstName,
        );
        const legalLastName = normalizeLegalName(
          signupOptions?.lastName || lastName,
        );

        if (role === UserRole.DRIVER && (!legalFirstName || !legalLastName)) {
          throw new BadRequestException(
            'Vos prénom(s) et votre nom exacts sont requis avant la vérification KYC. Le post-nom est facultatif.',
          );
        }
        assertProfileNames(legalFirstName, legalLastName);
        const referralAttribution = {
          referralCode: signupOptions?.referralCode,
          referralToken: signupOptions?.referralToken,
          referralProvider: signupOptions?.referralProvider,
          referralReferringLink: signupOptions?.referralReferringLink,
          referralCapturedAt: signupOptions?.referralCapturedAt,
        };

        await this.referralsService.assertReferralAttribution(
          referralAttribution,
        );

        if (vehicle && role !== UserRole.DRIVER) {
          throw new BadRequestException(
            'Les informations du véhicule sont uniquement autorisées pour les conducteurs',
          );
        }

        user = this.userRepository.create({
          googleId,
          email,
          phone,
          firstName: legalFirstName,
          lastName: legalLastName,
          gender: gender ?? null,
          profilePicture: profilePicture ?? undefined,
          role: driverState.role,
          driverCategory: resolveDriverCategory(signupOptions?.driverCategory, role === UserRole.DRIVER),
          isDriver: driverState.isDriver,
          driverOnboardingRequestedAt:
            role === UserRole.DRIVER ? new Date() : null,
          status: UserStatus.PENDING_KYC,
          isEmailVerified: true,
          isPhoneVerified: await this.registrationPhoneVerified(
            phone,
            signupOptions?.phoneVerificationToken,
          ),
        });

        let afterCommit: (() => Promise<void>) | undefined;
        user = await saveRegistrationWithPhone(this.userRepository, user, async (created, manager) => {
          afterCommit = await this.referralsService.registerUserInTransaction(manager, created.id, referralAttribution);
          if (vehicle && role === UserRole.DRIVER) {
            await this.vehiclesService.createForRegistration(manager, created, vehicle);
          }
        });
        await afterCommit?.();
        this.logger.log(`New user created via Google OAuth: ${user.id}`);
      }
    }

    this.assertUserCanAuthenticate(user);

    const tokens = await this.generateTokens(user, undefined, { googleId });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  private getAppleAudiences(): string[] {
    const raw =
      this.configService.get<string>('APPLE_CLIENT_IDS') ||
      this.configService.get<string>('APPLE_CLIENT_ID') ||
      '';

    return raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  private decodeJwtPart<T>(value: string, message: string): T {
    try {
      return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
    } catch {
      throw new UnauthorizedException(message);
    }
  }

  private async getApplePublicKeys(forceRefresh = false): Promise<AppleJwk[]> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.applePublicKeys.length > 0 &&
      this.applePublicKeysExpiresAt > now
    ) {
      return this.applePublicKeys;
    }

    if (this.applePublicKeysRequest) return this.applePublicKeysRequest;
    const controller = new AbortController();
    this.applePublicKeysRequest = withDeadline(async () => {
      const response = await fetch(APPLE_PUBLIC_KEYS_URL, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(
          `Apple keys request failed with status ${response.status}`,
        );
      }

      const jwks = (await response.json()) as AppleJwksResponse;
      controller.signal.throwIfAborted();
      if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
        throw new Error('Apple keys response did not include keys');
      }

      this.applePublicKeys = jwks.keys;
      this.applePublicKeysExpiresAt = now + APPLE_KEYS_CACHE_MS;
      return this.applePublicKeys;
    }, 5000, () => controller.abort()).catch(error => {
      this.logger.error('Unable to fetch Apple public keys', error);
      throw new ServiceUnavailableException(
        'La connexion avec Apple est temporairement indisponible. Réessayez plus tard.',
      );
    });
    try {
      return await this.applePublicKeysRequest;
    } finally {
      this.applePublicKeysRequest = undefined;
    }
  }

  private isAppleAudienceAllowed(
    audience: string | string[] | undefined,
    allowedAudiences: string[],
  ): boolean {
    if (!audience) {
      return false;
    }

    const tokenAudiences = Array.isArray(audience) ? audience : [audience];
    return tokenAudiences.some((aud) => allowedAudiences.includes(aud));
  }

  private isAppleEmailVerified(value: string | boolean | undefined): boolean {
    return value === true || value === 'true' || value === '1';
  }

  private validateAppleClaims(
    payload: AppleIdTokenPayload,
    allowedAudiences: string[],
    expectedNonce?: string,
  ): void {
    if (!payload.sub) {
      throw new UnauthorizedException(
        'La réponse de connexion Apple est invalide. Relancez la connexion.',
      );
    }

    if (payload.iss !== APPLE_ISSUER) {
      throw new UnauthorizedException(
        'L’origine de la réponse de connexion Apple n’a pas pu être vérifiée. Réessayez.',
      );
    }

    if (!this.isAppleAudienceAllowed(payload.aud, allowedAudiences)) {
      throw new UnauthorizedException(
        'Cette connexion Apple n’est pas destinée à cette application. Relancez la connexion.',
      );
    }

    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp + TOKEN_CLOCK_TOLERANCE_SECONDS < now) {
      throw new UnauthorizedException(
        'Votre connexion Apple a expiré. Reconnectez-vous.',
      );
    }

    if (payload.iat && payload.iat - TOKEN_CLOCK_TOLERANCE_SECONDS > now) {
      throw new UnauthorizedException(
        'L’heure de la réponse de connexion Apple est invalide. Relancez la connexion.',
      );
    }

    if (expectedNonce && payload.nonce !== expectedNonce) {
      throw new UnauthorizedException(
        'La réponse Apple ne correspond pas à cette tentative de connexion. Réessayez.',
      );
    }
  }

  private async verifyAppleIdToken(
    idToken: string,
    expectedNonce?: string,
  ): Promise<Pick<AppleAuthProfile, 'appleId' | 'email' | 'emailVerified'>> {
    const allowedAudiences = this.getAppleAudiences();
    if (allowedAudiences.length === 0) {
      this.logger.error('Missing APPLE_CLIENT_IDS / APPLE_CLIENT_ID');
      throw new UnauthorizedException(
        'La connexion avec Apple est temporairement indisponible.',
      );
    }

    const tokenParts = idToken.split('.');
    if (tokenParts.length !== 3) {
      throw new UnauthorizedException(
        'La connexion avec Apple n’a pas pu être vérifiée. Réessayez.',
      );
    }

    const [encodedHeader, encodedPayload, encodedSignature] = tokenParts;
    const header = this.decodeJwtPart<AppleJwtHeader>(
      encodedHeader,
      'La réponse de connexion Apple est invalide. Relancez la connexion.',
    );
    const payload = this.decodeJwtPart<AppleIdTokenPayload>(
      encodedPayload,
      'La réponse de connexion Apple est invalide. Relancez la connexion.',
    );

    if (header.alg !== 'RS256' || !header.kid) {
      throw new UnauthorizedException(
        'La réponse de connexion Apple est invalide. Relancez la connexion.',
      );
    }

    let appleKeys = await this.getApplePublicKeys();
    let appleKey = appleKeys.find((key) => key.kid === header.kid);

    if (!appleKey) {
      appleKeys = await this.getApplePublicKeys(true);
      appleKey = appleKeys.find((key) => key.kid === header.kid);
    }

    if (!appleKey) {
      throw new UnauthorizedException(
        'La connexion avec Apple n’a pas pu être vérifiée. Réessayez.',
      );
    }

    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const publicKey = createPublicKey({ key: appleKey, format: 'jwk' });
    const signature = Buffer.from(encodedSignature, 'base64url');
    const isSignatureValid = verifySignature(
      'RSA-SHA256',
      Buffer.from(signingInput),
      publicKey,
      signature,
    );

    if (!isSignatureValid) {
      throw new UnauthorizedException(
        'L’authenticité de la réponse Apple n’a pas pu être vérifiée. Relancez la connexion.',
      );
    }

    this.validateAppleClaims(payload, allowedAudiences, expectedNonce);
    const appleId = payload.sub;
    if (!appleId) {
      throw new UnauthorizedException(
        'La réponse de connexion Apple est invalide. Relancez la connexion.',
      );
    }

    return {
      appleId,
      email: payload.email,
      emailVerified: this.isAppleEmailVerified(payload.email_verified),
    };
  }

  async appleMobileLogin(dto: AppleMobileAuthDto): Promise<AuthResponseDto> {
    const appleProfile = await this.verifyAppleIdToken(dto.idToken, dto.nonce);

    return this.validateAppleUser(
      {
        ...appleProfile,
        firstName: dto.firstName,
        lastName: dto.lastName,
      },
      dto.phone,
      dto,
    );
  }

  async validateAppleUser(
    appleProfile: AppleAuthProfile,
    phone?: string,
    signupOptions?: Pick<
      AppleMobileAuthDto,
      | 'gender'
      | 'driverCategory'
      | 'phoneVerificationToken'
      | 'role'
      | 'isDriver'
      | 'vehicle'
      | 'referralCode'
      | 'referralToken'
      | 'referralProvider'
      | 'referralReferringLink'
      | 'referralCapturedAt'
    >,
  ): Promise<AuthResponseDto> {
    const { appleId, email, firstName, lastName, emailVerified } = appleProfile;
    if (phone) phone = canonicalAccountPhone(phone);

    let user = await this.userRepository.findOne({
      where: { appleId },
    });

    if (user) {
      this.assertOAuthUserCanAuthenticate(user);

      const tokens = await this.generateTokens(user, undefined, { appleId });
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      };
    }

    if (email) {
      user = await this.userRepository.findOne({
        where: { email },
      });
    }

    if (user) {
      this.assertOAuthUserCanAuthenticate(user);
      throw implicitOAuthLinkRefused();
    } else {
      if (email && emailVerified !== true) {
        throw new UnauthorizedException('L’adresse email Apple doit être vérifiée par Apple.');
      }
      if (!phone) {
        throw new UnauthorizedException(
          'Le numéro de téléphone est requis pour la première inscription Apple',
        );
      }

      await assertPhoneNotDeleted(this.userRepository.manager, phone);
      const phoneOwner = await this.userRepository.findOne({
        where: { phone: accountPhoneWhere(phone, false) },
      });
      if (accountReservesPhone(phoneOwner)) {
        throw new UnauthorizedException(
          'Ce numéro de téléphone est déjà utilisé',
        );
      }
      if (phoneOwner) throw blockedRegistrationPhone();

      const role = signupOptions?.role ?? UserRole.PASSENGER;
      assertSelfServiceUserRole(role);

      const vehicle = signupOptions?.vehicle;
      const driverState = resolveSelfServiceDriverState({
        role,
        isDriver: signupOptions?.isDriver,
        hasVehicle: Boolean(vehicle),
      });
      const legalFirstName = normalizeLegalName(firstName);
      const legalLastName = normalizeLegalName(lastName);

      if (role === UserRole.DRIVER && (!legalFirstName || !legalLastName)) {
        throw new BadRequestException(
          'Vos prénom(s) et votre nom exacts sont requis avant la vérification KYC. Le post-nom est facultatif.',
        );
      }
      assertProfileNames(legalFirstName, legalLastName);
      const referralAttribution = {
        referralCode: signupOptions?.referralCode,
        referralToken: signupOptions?.referralToken,
        referralProvider: signupOptions?.referralProvider,
        referralReferringLink: signupOptions?.referralReferringLink,
        referralCapturedAt: signupOptions?.referralCapturedAt,
      };

      await this.referralsService.assertReferralAttribution(
        referralAttribution,
      );

      if (vehicle && role !== UserRole.DRIVER) {
        throw new BadRequestException(
          'Les informations du véhicule sont uniquement autorisées pour les conducteurs',
        );
      }

      user = this.userRepository.create({
        appleId,
        email,
        phone,
        firstName: legalFirstName,
        lastName: legalLastName,
        gender: signupOptions?.gender ?? null,
        role: driverState.role,
        driverCategory: resolveDriverCategory(signupOptions?.driverCategory, role === UserRole.DRIVER),
        isDriver: driverState.isDriver,
        driverOnboardingRequestedAt:
          role === UserRole.DRIVER ? new Date() : null,
        status: UserStatus.PENDING_KYC,
        isEmailVerified: emailVerified,
        isPhoneVerified: await this.registrationPhoneVerified(
          phone,
          signupOptions?.phoneVerificationToken,
        ),
      });

      let afterCommit: (() => Promise<void>) | undefined;
      user = await saveRegistrationWithPhone(this.userRepository, user, async (created, manager) => {
        afterCommit = await this.referralsService.registerUserInTransaction(manager, created.id, referralAttribution);
        if (vehicle && role === UserRole.DRIVER) {
          await this.vehiclesService.createForRegistration(manager, created, vehicle);
        }
      });
      await afterCommit?.();
      this.logger.log(`New user created via Apple OAuth: ${user.id}`);
    }

    this.assertUserCanAuthenticate(user);

    const tokens = await this.generateTokens(user, undefined, { appleId });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  private assertOAuthUserCanAuthenticate(user: User): void {
    this.assertUserCanAuthenticate(user);
    if (!isSelfServiceUserRole(user.role)) {
      throw new UnauthorizedException(
        'Ce compte doit utiliser la connexion back-office.',
      );
    }
  }

  private async registrationPhoneVerified(
    phone: string,
    token?: string,
  ): Promise<boolean> {
    const required = this.configService.get('NODE_ENV') === 'production' || String(
      this.configService.get('REGISTRATION_PHONE_OTP_REQUIRED') ?? 'false',
    ).trim().toLowerCase() === 'true';
    if (!token) {
      if (required) {
        throw new BadRequestException({
          code: 'PHONE_VERIFICATION_REQUIRED',
          message: 'Vérifiez votre numéro par SMS avant de créer votre compte.',
        });
      }
      return false;
    }
    if (!(await this.otpService.consumePhoneVerificationProof(phone, token))) {
      throw new BadRequestException({
        code: 'PHONE_VERIFICATION_INVALID',
        message: 'La vérification du numéro a expiré ou a déjà été utilisée. Demandez un nouveau code.',
      });
    }
    // Consume before writing the account; fail closed on DB failure. A failed
    // registration then needs a new OTP, never a reusable identity assertion.
    return true;
  }

  private async generateTokens(
    user: User,
    manager?: EntityManager,
    credential?: AuthenticatedCredential,
  ) {
    const tokens = await this.signTokens(user);
    const patch = {
      accessToken: tokenFingerprint(tokens.accessToken),
      refreshToken: tokenFingerprint(tokens.refreshToken),
      ...(credential ? { lastLoginAt: new Date() } : {}),
    };
    // Existing-account logins sign before this single conditional write, without
    // holding a SQL lock during provider verification or bcrypt. The write
    // serializes with PIN reset, suspension and unlinking.
    const result = await (manager?.getRepository(User) ?? this.userRepository).update(
      credential ? authenticatedSessionWhere(user, credential) : user.id,
      patch,
    );
    if (credential && result.affected !== 1) throw authenticationChanged();
    Object.assign(user, patch);
    return tokens;
  }

  private async signTokens(user: User) {
    const payload = {
      // A logout followed by a login in the same second must not revive a JWT.
      jti: randomUUID(),
      sub: user.id,
      phone: user.phone,
      role: user.role,
      status: user.status,
    };

    // Access token: 1 day (1d)
    const accessToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get<string>('JWT_SECRET'),
      expiresIn: this.configService.get<string>('JWT_EXPIRES_IN') || '1d',
    });

    // Preserve the existing refresh lifetime for installed clients.
    const refreshToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.get<string>('JWT_REFRESH_SECRET'),
      expiresIn:
        this.configService.get<string>('JWT_REFRESH_EXPIRES_IN') || '90d',
    });

    return { accessToken, refreshToken };
  }
}
