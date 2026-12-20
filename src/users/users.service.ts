import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Not, In, DataSource } from 'typeorm';
import type { Point } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { AccountDeletionSource, User, UserStatus } from './entities/user.entity';
import { assertProfileName } from './profile-name/profile-name.policy';
import { AccountLifecycleService } from './account-lifecycle.service';
import { KycDocument, KycProvider, KycStatus } from './entities/kyc-document.entity';
import {
  FavoriteLocation,
  FavoriteLocationType,
} from './entities/favorite-location.entity';
import {
  UpdateProfileDto,
  UploadKycDto,
  SendPhoneVerificationOtpDto,
  PhoneVerificationContext,
  VerifyPhoneOtpDto,
  ChangePinDto,
  PublicUserInfoDto,
} from './dto/user.dto';
import {
  CreateFavoriteLocationDto,
  UpdateFavoriteLocationDto,
  FavoriteLocationResponse,
} from './dto/favorite-location.dto';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { Message } from '../chat/entities/message.entity';
import { Rating } from '../ratings/entities/rating.entity';
import { Vehicle } from '../vehicles/entities/vehicle.entity';
import { FileUploadService } from '../common/services/file-upload.service';
import { OtpService } from '../otp/otp.service';
import { isPrivateDeliveryError } from '../otp/public-otp.policy';
import { Express } from 'express';
import { UserRole } from './entities/user.entity';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { assertSelfServiceUserRole, isBackOfficeRole } from './user-role.policy';
import { activateRequestedDriver } from './driver-activation';
import { resolveDriverCategory } from './driver-category';
import { accountReservesPhone } from './registration-phone.policy';
import { assertPhoneNotDeleted, blockedRegistrationPhone } from './deleted-phone.policy';
import {
  accountPhoneWhere,
  authAccountPhoneWhere,
  canonicalAccountPhone,
} from './phone-identity';
import { buildProfileState, LATEST_IDENTITY_ORDER } from './profile-state';
import {
  areLegalNamesEquivalent,
  normalizeLegalName,
} from './legal-identity.util';

@Injectable()
export class UsersService {
  @Inject(AccountLifecycleService)
  private readonly accountLifecycle: AccountLifecycleService;
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(KycDocument)
    private kycDocumentRepository: Repository<any>,
    @InjectRepository(Trip)
    private tripRepository: Repository<Trip>,
    @InjectRepository(Booking)
    private bookingRepository: Repository<Booking>,
    @InjectRepository(Message)
    private messageRepository: Repository<Message>,
    @InjectRepository(FavoriteLocation)
    private favoriteLocationRepository: Repository<FavoriteLocation>,
    @InjectRepository(Rating)
    private ratingRepository: Repository<Rating>,
    @InjectRepository(Vehicle)
    private vehicleRepository: Repository<Vehicle>,
    private fileUploadService: FileUploadService,
    private otpService: OtpService,
    private subscriptionsService: SubscriptionsService,
    private readonly dataSource: DataSource,
    private configService: ConfigService,
  ) {}

  private toSafeUser(user: User) {
    const {
      password,
      accessToken,
      refreshToken,
      googleId,
      appleId,
      fcmToken,
      ...safeUser
    } = user;
    return safeUser;
  }

  private collectAccountFiles(
    user: User,
    kycDocuments: KycDocument[],
  ): string[] {
    const filePaths = [
      user.profilePicture,
      ...kycDocuments.flatMap((document) => [
        document.cniFrontUrl,
        ...(Array.isArray(document.cniFrontUrls) ? document.cniFrontUrls : []),
        document.cniBackUrl,
        document.selfieUrl,
      ]),
    ];

    return Array.from(
      new Set(filePaths.filter((filePath): filePath is string => !!filePath)),
    );
  }

  private async deleteAccountFiles(
    filePaths: string[],
    userId: string,
  ): Promise<void> {
    const results = await Promise.allSettled(
      filePaths.map((filePath) => this.fileUploadService.deleteFile(filePath)),
    );

    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const reason: unknown = result.reason;
        const reasonMessage =
          reason instanceof Error ? reason.message : String(reason);
        this.logger.warn(
          `Failed to delete account file for user ${userId}: ${filePaths[index]} - ${reasonMessage}`,
        );
      }
    });
  }

  /**
   * Convert S3 keys to presigned URLs for user profile picture
   */
  private async enrichUserWithPresignedUrls(user: User): Promise<User> {
    if (user.profilePicture) {
      user.profilePicture =
        (await this.fileUploadService.getPresignedUrlIfS3Key(
          user.profilePicture,
        )) || user.profilePicture;
    }
    return user;
  }

  /**
   * Convert S3 keys to presigned URLs for KYC documents
   */
  private async enrichKycWithPresignedUrls(
    kyc: KycDocument,
  ): Promise<KycDocument> {
    if (kyc.cniFrontUrl) {
      kyc.cniFrontUrl =
        (await this.fileUploadService.getPresignedUrlIfS3Key(
          kyc.cniFrontUrl,
          true,
        )) || kyc.cniFrontUrl;
    }
    // Handle array of CNI front URLs
    if (kyc.cniFrontUrls && Array.isArray(kyc.cniFrontUrls)) {
      kyc.cniFrontUrls = await Promise.all(
        kyc.cniFrontUrls.map((url) =>
          this.fileUploadService
            .getPresignedUrlIfS3Key(url, true)
            .then((presigned) => presigned || url),
        ),
      );
    }
    if (kyc.cniBackUrl) {
      kyc.cniBackUrl =
        (await this.fileUploadService.getPresignedUrlIfS3Key(kyc.cniBackUrl, true)) ||
        kyc.cniBackUrl;
    }
    if (kyc.selfieUrl) {
      kyc.selfieUrl =
        (await this.fileUploadService.getPresignedUrlIfS3Key(kyc.selfieUrl, true)) ||
        kyc.selfieUrl;
    }
    return kyc;
  }

  async findAuthIdentity(id: string) {
    if (!id) return null;
    return this.userRepository.findOne({ where: { id }, select: [
      'id', 'email', 'phone', 'role', 'status', 'isActive', 'passwordChangeRequired',
      'accessToken',
    ] });
  }

  async findOne(id: string): Promise<User> {
    this.logger.debug(`Fetching user: ${id}`);

    const user = await this.userRepository.findOne({
      where: { id },
      relations: ['vehicles', 'kycDocuments'],
    });

    if (!user) {
      this.logger.warn(`User not found: ${id}`);
      throw new NotFoundException('Utilisateur non trouvé');
    }

    return user;
  }

  async getProfileSummary(userId: string) {
    const user = await this.findOne(userId);

    const [tripsAsDriver, bookingsAsPassenger, bookingsAsDriver, messagesSent] =
      await Promise.all([
        this.tripRepository.count({ where: { driverId: userId } }),
        this.bookingRepository.count({ where: { passengerId: userId } }),
        this.bookingRepository
          .createQueryBuilder('booking')
          .innerJoin('booking.trip', 'trip')
          .where('trip.driverId = :userId', { userId })
          .getCount(),
        this.messageRepository.count({ where: { senderId: userId } }),
      ]);

    // Convert S3 keys to presigned URLs
    const enrichedUser = await this.enrichUserWithPresignedUrls(user);
    const premium = await this.subscriptionsService.getPremiumOverview(user.id);

    return {
      profileState: buildProfileState(user),
      user: {
        ...this.toSafeUser(enrichedUser),
        // Phone ownership remains factual; it is no longer an onboarding step.
        phoneVerificationRequired: false,
        isPremium: premium.isPremium,
        premiumBadge: premium.premiumBadgeEnabled,
      },
      stats: {
        vehicles: user.vehicles?.length ?? 0,
        tripsAsDriver,
        bookingsAsPassenger,
        bookingsAsDriver,
        messagesSent,
      },
    };
  }

  async deactivateAccount(userId: string): Promise<{ message: string }> {
    this.logger.warn(`Deleting account for user: ${userId}`);

    const user = await this.findOne(userId);

    const alreadyDeleted =
      user.status === UserStatus.INACTIVE &&
      !user.isActive &&
      !user.email &&
      !user.phone &&
      !user.googleId &&
      !user.appleId;

    // Retrying also retires resources left by older versions of account deletion.

    const kycDocuments = (await this.kycDocumentRepository.find({
      where: { userId },
    })) as KycDocument[];
    const filesToDelete = this.collectAccountFiles(user, kycDocuments);
    await this.accountLifecycle.deactivate(userId, UserStatus.INACTIVE, async (manager) => {
      const userRepository = manager.getRepository(User);
      await manager.getRepository(FavoriteLocation).delete({ userId });
      await manager.getRepository(KycDocument).delete({ userId });
      await userRepository.update(userId, {
        email: () => 'NULL',
        googleId: () => 'NULL',
        appleId: () => 'NULL',
        phone: () => 'NULL',
        deletedAt: () => 'COALESCE("deletedAt", CURRENT_TIMESTAMP)',
        // Only this authenticated self-service path requests phone reuse. The DB
        // preserves earlier admin sanctions and unknown deletion provenance.
        deletionSource: AccountDeletionSource.SELF,
        password: () => 'NULL',
        firstName: 'Compte',
        lastName: 'supprimé',
        gender: () => 'NULL',
        profilePicture: () => 'NULL',
        role: UserRole.PASSENGER,
        status: UserStatus.INACTIVE,
        fcmToken: null,
        isEmailVerified: false,
        isPhoneVerified: false,
        isActive: false,
        isDriver: false,
        accessToken: null,
        refreshToken: null,
        lastLoginAt: () => 'NULL',
      });
    });

    await this.deleteAccountFiles(filesToDelete, userId);

    this.logger.warn(`Account deleted for user: ${userId}`);

    return { message: alreadyDeleted ? 'Compte déjà supprimé' : 'Compte supprimé avec succès' };
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.userRepository.findOne({ where: { email } });
  }

  async updateProfile(
    userId: string,
    updateProfileDto: UpdateProfileDto,
    profilePictureFile?: Express.Multer.File,
  ): Promise<User> {
    this.logger.log(`Updating profile for user: ${userId}`);

    const user = await this.findOne(userId);

    const categoryChanges = updateProfileDto.driverCategory === undefined ? {} : {
      driverCategory: resolveDriverCategory(updateProfileDto.driverCategory,
        !isBackOfficeRole(user.role) && (user.role === UserRole.DRIVER || user.isDriver ||
          Boolean(user.driverOnboardingRequestedAt) || updateProfileDto.role === UserRole.DRIVER)),
    };

    if (updateProfileDto.role) {
      assertSelfServiceUserRole(updateProfileDto.role);
      if (
        updateProfileDto.role !== user.role &&
        updateProfileDto.role !== UserRole.DRIVER
      ) {
        throw new BadRequestException(
          'Le rôle ne peut pas être modifié dans les informations du profil.',
        );
      }
      if (isBackOfficeRole(user.role))
        throw new BadRequestException(
          'Le rôle de ce compte ne peut pas être modifié ici.',
        );
    }

    if (updateProfileDto.phone) {
      updateProfileDto.phone = canonicalAccountPhone(updateProfileDto.phone);
      // Formatting alone must not clear verification or rewrite a legacy
      // identifier, especially while a historical collision awaits review.
      let previousIdentity: string | null = null;
      try { if (user.phone) previousIdentity = canonicalAccountPhone(user.phone); }
      catch { /* A malformed legacy identity must also be reviewed by support. */ }
      if (previousIdentity === updateProfileDto.phone) updateProfileDto.phone = user.phone;
    }
    const phoneChanged =
      Boolean(updateProfileDto.phone) && updateProfileDto.phone !== user.phone;
    if (phoneChanged) {
      // The registered number is the financial second factor. A stolen session
      // must not be able to redirect that factor through ordinary profile edit.
      if (isBackOfficeRole(user.role)) throw new ForbiddenException({
        code: 'ADMIN_PHONE_CHANGE_REQUIRES_SUPPORT',
        message: 'Le numéro de sécurité administrateur ne peut pas être modifié depuis le profil. Contactez le responsable de sécurité.',
      });
      throw new ForbiddenException({
        code: 'PHONE_CHANGE_REQUIRES_SUPPORT',
        message: 'Le numéro de connexion ne peut pas être remplacé depuis le profil. Contactez le support pour un changement sécurisé.',
      });
    }

    const previousProfilePicture = user.profilePicture;

    const normalizedFirstName =
      updateProfileDto.firstName === undefined
        ? undefined
        : normalizeLegalName(updateProfileDto.firstName);
    const normalizedLastName =
      updateProfileDto.lastName === undefined
        ? undefined
        : normalizeLegalName(updateProfileDto.lastName);
    const changesLegalIdentity =
      (normalizedFirstName !== undefined &&
        !areLegalNamesEquivalent(normalizedFirstName, user.firstName)) ||
      (normalizedLastName !== undefined &&
        !areLegalNamesEquivalent(normalizedLastName, user.lastName));
    const hasApprovedKyc = user.kycDocuments?.some(
      (document) => document.status === KycStatus.APPROVED,
    );

    if (changesLegalIdentity && hasApprovedKyc) {
      throw new BadRequestException(
        'Vos noms sont protégés après validation KYC. Contactez le support pour déclarer un changement légal et relancer la vérification.',
      );
    }

    if (normalizedFirstName !== undefined) {
      if (!hasApprovedKyc) assertProfileName(normalizedFirstName, 'firstName');
      user.firstName = normalizedFirstName;
    }

    if (normalizedLastName !== undefined) {
      if (!hasApprovedKyc) assertProfileName(normalizedLastName, 'lastName');
      user.lastName = normalizedLastName;
    }

    if (updateProfileDto.gender !== undefined) {
      user.gender = updateProfileDto.gender;
    }

    if (profilePictureFile) {
      const uploadedUrl = await this.fileUploadService.saveFile(
        profilePictureFile,
        'profiles',
      );

      if (uploadedUrl) {
        user.profilePicture = uploadedUrl;
      }
    }

    // A profile write must not restore a stale role after concurrent activation.
    const profileChanges = {
      ...categoryChanges,
      firstName: user.firstName,
      lastName: user.lastName,
      gender: user.gender,
      // A regular profile save must never restore a stale phone/ownership flag,
      // including when the client resends its unchanged phone for compatibility.
      profilePicture: user.profilePicture,
    };
    if (updateProfileDto.role === UserRole.DRIVER) {
      await this.dataSource.transaction(async (manager) => {
        await activateRequestedDriver(manager, userId, {
          request: true,
          requireReady: true,
        });
        await manager.getRepository(User).update(userId, profileChanges);
      });
    } else {
      await this.userRepository.update(userId, profileChanges);
    }
    const updatedUser = await this.findOne(userId);

    if (
      profilePictureFile &&
      previousProfilePicture &&
      previousProfilePicture !== updatedUser.profilePicture
    ) {
      await this.fileUploadService.deleteFile(previousProfilePicture);
    }

    this.logger.log(`Profile updated successfully for user: ${userId}`);

    // Convert S3 key to presigned URL before returning
    return await this.enrichUserWithPresignedUrls(updatedUser);
  }

  async activateDriver(userId: string, requireReady = false): Promise<User> {
    await this.dataSource.transaction((manager) =>
      activateRequestedDriver(manager, userId, { request: true, requireReady }),
    );
    return this.toSafeUser(await this.findOne(userId)) as User;
  }

  async uploadKyc(
    userId: string,
    uploadKycDto: UploadKycDto,
    files?: {
      cniFront?: Express.Multer.File[];
      cniBack?: Express.Multer.File[];
      selfie?: Express.Multer.File[];
    },
  ): Promise<KycDocument> {
    const provider = this.configService.get<string>('KYC_PROVIDER')?.trim().toLowerCase();
    if (provider === 'aws' || provider === 'didit' ||
        this.configService.get('AWS_KYC_ENABLED') === 'true' ||
        this.configService.get('DIDIT_KYC_ENABLED') === 'true') {
      throw new BadRequestException({
        code: 'KYC_APP_UPDATE_REQUIRED',
        message: 'Utilisez le parcours de vérification d’identité de l’application à jour.',
      });
    }

    // 1. User Existence Check (Fail Fast)
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException(`User with ID ${userId} not found.`);
    }

    // 2. Existing KYC Check Logic (Allow RETRY if REJECTED)
    const existingKyc = await this.kycDocumentRepository.findOne({
      where: { userId },
      order: LATEST_IDENTITY_ORDER,
    });

    if (existingKyc) {
      if (existingKyc.status === KycStatus.APPROVED) {
        throw new BadRequestException(
          'ÉCHEC : Votre document KYC a déjà été approuvé. Vous ne pouvez pas soumettre un nouveau document KYC.',
        );
      }
      if (existingKyc.status === KycStatus.PENDING) {
        throw new BadRequestException(
          'ÉCHEC : Vous avez déjà un document KYC en attente de vérification. Veuillez patienter pendant que nous examinons votre demande.',
        );
      }
    }

    // 3. File Presence Check
    const cniFrontFiles = files?.cniFront || [];
    const cniBackFile = files?.cniBack?.[0];
    const selfieFile = files?.selfie?.[0];

    if (cniFrontFiles.length > 2) {
      throw new BadRequestException(
        `ÉCHEC : Nombre de photos CNI invalide. Vous pouvez fournir au maximum 2 photos du recto de votre carte d'identité (${cniFrontFiles.length} fournies).`,
      );
    }

    if (cniFrontFiles.length === 0 || !selfieFile) {
      const missingFiles: string[] = [];
      if (cniFrontFiles.length === 0) {
        missingFiles.push('cniFront (recto de la CNI)');
      }
      if (!selfieFile) missingFiles.push('selfie (photo selfie)');

      throw new BadRequestException(
        `ÉCHEC : Fichiers manquants. Veuillez fournir tous les documents requis.\n\nFichiers manquants : ${missingFiles.join(', ')}\n\nTous les fichiers suivants sont requis :\n- cniFront : Photo du recto de votre carte d'identité\n- selfie : Photo selfie de vous-même`,
      );
    }

    // Legacy uploads are evidence for human review only. Facial similarity is not proof of identity.
    const uploaded: string[] = [];
    const store = async (file: Express.Multer.File) => {
      const key = await this.fileUploadService.saveFile(file, 'kyc');
      if (!key) throw new BadRequestException('Document KYC non enregistré.');
      uploaded.push(key);
      return key;
    };

    let saved: KycDocument;
    let commitPending = false;
    try {
      const cniFrontUrls: string[] = [];
      for (const file of cniFrontFiles) cniFrontUrls.push(await store(file));
      const cniBackUrl = cniBackFile ? await store(cniBackFile) : null;
      const selfieUrl = await store(selfieFile);

      saved = await this.dataSource.transaction(async manager => {
        const lockedUser = await manager.getRepository(User).findOne({
          where: { id: userId }, lock: { mode: 'pessimistic_write' },
        });
        if (!lockedUser) throw new NotFoundException('Utilisateur introuvable');
        const documents = manager.getRepository(KycDocument);
        const latest = await documents.findOne({ where: { userId }, order: LATEST_IDENTITY_ORDER });
        if (latest?.id !== existingKyc?.id || (latest && latest.status !== KycStatus.REJECTED)) {
          throw new BadRequestException('Votre dossier a changé. Actualisez votre statut KYC.');
        }

        // Never overwrite an earlier decision or reuse its provider session and reviewer.
        const row = await documents.save(documents.create({
          userId, provider: KycProvider.LEGACY, status: KycStatus.PENDING,
          cniFrontUrl: cniFrontUrls[0], cniFrontUrls, cniBackUrl, selfieUrl,
          documentNumber: uploadKycDto.documentNumber,
        }));
        commitPending = true;
        return row;
      });
    } catch (error) {
      // On a lost COMMIT reply the evidence might already be referenced.
      if (!commitPending) {
        const cleanup = await Promise.allSettled(uploaded.map(key => this.fileUploadService.deleteFile(key)));
        if (cleanup.some(result => result.status === 'rejected')) {
          this.logger.warn('Nettoyage incomplet des pièces KYC non enregistrées.');
        }
      } else {
        this.logger.warn('Confirmation de transaction KYC manquante. Vérifier les pièces enregistrées.');
      }
      throw error;
    }

    return this.enrichKycWithPresignedUrls(saved);
  }

  async getKycStatus(userId: string): Promise<KycDocument | null> {
    const kyc = await this.kycDocumentRepository.findOne({
      where: { userId },
      order: LATEST_IDENTITY_ORDER,
    });

    this.logger.log(`Fetching KYC status for user: ${kyc} ${userId}`);
    if (!kyc) {
      return null;
    }

    const thisUserKyc = await this.enrichKycWithPresignedUrls(kyc);

    // Convert S3 keys to presigned URLs before returning
    return thisUserKyc;
  }

  async updateFcmToken(userId: string, fcmToken: string): Promise<void> {
    if (typeof fcmToken !== 'string' || !/^[\x21-\x7E]{1,1024}$/.test(fcmToken)) {
      throw new BadRequestException('Identifiant de notification invalide.');
    }
    this.logger.debug(`Updating FCM token for user: ${userId}`);

    await this.userRepository.manager.transaction(async manager => {
      // Serialize device ownership changes across backend replicas, never over HTTP.
      await manager.query('SELECT pg_advisory_xact_lock(782341, 1)');
      const users = manager.getRepository(User);
      const current = await users.findOne({ where: { id: userId }, select: ['id', 'fcmToken'] });
      if (!current) throw new NotFoundException('Utilisateur non trouvé');
      await manager.query(`DELETE FROM driver_notification_clients WHERE "userId" IN (
        SELECT id FROM users WHERE ("fcmToken" = $1 AND id <> $2)
        OR (id = $2 AND "fcmToken" IS DISTINCT FROM $1))`, [fcmToken, userId]);
      await manager.query(`DELETE FROM app_update_clients WHERE "userId" IN (
        SELECT id FROM users WHERE ("fcmToken" = $1 AND id <> $2)
        OR (id = $2 AND "fcmToken" IS DISTINCT FROM $1))`, [fcmToken, userId]);
      await users.createQueryBuilder().update(User).set({ fcmToken: null })
        .where('"fcmToken" = :fcmToken AND id <> :userId', { fcmToken, userId }).execute();
      await users.update(userId, { fcmToken });
    });

    this.logger.debug(`FCM token updated for user: ${userId}`);
  }

  /**
   * Optional phone verification, retained for applications already in stores.
   * @param sendOtpDto DTO containing phone number and context
   * @returns Success message
   */
  async sendPhoneVerificationOtp(
    sendOtpDto: SendPhoneVerificationOtpDto,
    clientIp?: string,
  ): Promise<{ message: string; codeLength?: number; expiresInSeconds?: number }> {
    const phone = canonicalAccountPhone(sendOtpDto.phone);
    if (clientIp) await this.otpService.reservePublicRequest(phone, clientIp);
    if (sendOtpDto.context === PhoneVerificationContext.REGISTRATION) {
      await assertPhoneNotDeleted(this.userRepository.manager, phone);
    }
    const existingUser = await this.userRepository.findOne({
      where: {
        phone: sendOtpDto.context === PhoneVerificationContext.REGISTRATION
          ? accountPhoneWhere(phone, false)
          : authAccountPhoneWhere(phone),
      },
      select: ['id', 'isActive', 'status'],
    });
    const response = {
      message: 'Si ce numéro est éligible, un code de vérification sera envoyé.',
      codeLength: 5,
      expiresInSeconds: this.otpService.validitySeconds('phone_verification'),
    };
    if (sendOtpDto.context === PhoneVerificationContext.REGISTRATION) {
      if (accountReservesPhone(existingUser)) return response;
      if (existingUser) throw blockedRegistrationPhone();
    } else if (!accountReservesPhone(existingUser)) return response;
    try {
      await this.otpService.sendOtp(phone, 'phone_verification');
    } catch (error) {
      if (!isPrivateDeliveryError(error)) throw error;
    }
    return response;
  }

  /**
   * A signup/login code must never consume a forgotten-PIN challenge.
   * @param verifyOtpDto DTO containing phone number and OTP code
   * @returns Verification result
   */
  async verifyPhoneOtp(
    verifyOtpDto: VerifyPhoneOtpDto,
  ): Promise<{ message: string; valid: boolean; verificationToken?: string; expiresInSeconds?: number }> {
    const phone = canonicalAccountPhone(verifyOtpDto.phone);
    const verification = await this.otpService.verifyOtp(
      phone,
      verifyOtpDto.otp,
      'phone_verification',
    );
    if (!verification.valid) {
      throw new BadRequestException(
        'Code OTP invalide ou expiré. Demandez un nouveau code par SMS.',
      );
    }
    // Keep eligibility in the UPDATE: a concurrent suspension/deactivation
    // must not be bypassed after verification. Mobishastra also returns a
    // one-use proof for registration; it is not a login or PIN reset token.
    await this.userRepository.update(
      {
        phone: authAccountPhoneWhere(phone),
        isPhoneVerified: false,
        isActive: true,
        status: Not(In([UserStatus.INACTIVE, UserStatus.SUSPENDED])),
      },
      { isPhoneVerified: true },
    );
    return {
      message: 'Code OTP vérifié avec succès', valid: true,
      ...(verification.verificationToken ? {
        verificationToken: verification.verificationToken,
        expiresInSeconds: verification.expiresInSeconds,
      } : {}),
    };
  }

  // ==================== PIN Management Methods ====================

  async requestPinChangeOtp(userId: string): Promise<{
    message: string;
    codeLength: number;
    expiresInSeconds: number;
  }> {
    const user = await this.pinChangeUser(userId);
    const delivery = await this.otpService.sendOtp(user.phone, 'pin_change');
    return {
      message: 'Code de modification envoyé par SMS au numéro de votre compte.',
      codeLength: 6,
      expiresInSeconds: delivery.expiresInSeconds ?? 300,
    };
  }

  private async pinChangeUser(userId: string): Promise<User> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'role', 'phone', 'password', 'isActive', 'status'],
    });
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    if (isBackOfficeRole(user.role)) {
      throw new BadRequestException(
        'Utilisez le changement de mot de passe administrateur pour ce compte',
      );
    }
    if (
      !user.isActive ||
      [UserStatus.INACTIVE, UserStatus.SUSPENDED].includes(user.status)
    ) {
      throw new BadRequestException('Ce compte ne peut pas modifier son code PIN.');
    }
    if (!user.phone || !user.password) {
      throw new BadRequestException(
        'Utilisez la réinitialisation par OTP pour définir votre code PIN.',
      );
    }
    return user;
  }

  async changePin(userId: string, changePinDto: ChangePinDto): Promise<void> {
    this.logger.log(`Changing PIN for user ${userId}`);

    const user = await this.pinChangeUser(userId);

    // Keep a defensive runtime check in addition to DTO validation.
    if (!changePinDto.oldPin) {
      throw new BadRequestException(
        "L'ancien code PIN est requis. Utilisez la réinitialisation par OTP si vous l'avez oublié.",
      );
    }

    if (!user.password) {
      this.logger.warn(`PIN change failed: User ${userId} has no PIN set`);
      throw new BadRequestException(
        'Aucun code PIN défini pour ce compte. Utilisez la réinitialisation par OTP.',
      );
    }

    if (!/^\d{6}$/.test(changePinDto.otp || '')) {
      throw new BadRequestException({
        code: 'PIN_CHANGE_OTP_REQUIRED',
        message:
          'Un code SMS est requis. Actualisez l’application ou utilisez « PIN oublié ».',
      });
    }
    const verification = await this.otpService.verifyOtp(
      user.phone,
      changePinDto.otp,
      'pin_change',
    );
    if (!verification.valid) {
      throw new BadRequestException({
        code: 'PIN_CHANGE_OTP_INVALID',
        message: 'Code OTP invalide ou expiré.',
      });
    }

    // Consume the dedicated one-time phone proof BEFORE testing the PIN.
    // A stolen session alone must not provide an unlimited four-digit oracle.
    const isOldPinValid = await bcrypt.compare(changePinDto.oldPin, user.password);
    if (!isOldPinValid) {
      throw new UnauthorizedException('Ancien code PIN invalide. Demandez un nouveau code SMS pour réessayer.');
    }
    if (changePinDto.oldPin === changePinDto.newPin) {
      throw new BadRequestException("Le nouveau code PIN doit être différent de l'ancien");
    }

    const saltRounds = 10;
    const hashedNewPin = await bcrypt.hash(changePinDto.newPin, saltRounds);

    // Compare-and-set: do not overwrite a concurrent phone/PIN/account change.
    // The external OTP call and bcrypt run outside any database row lock.
    const updated = await this.userRepository.update(
      {
        id: userId,
        phone: user.phone,
        password: user.password,
        role: user.role,
        isActive: true,
        status: Not(In([UserStatus.INACTIVE, UserStatus.SUSPENDED])),
      },
      {
        password: hashedNewPin,
        // The dedicated SMS OTP proved this unchanged phone's ownership too.
        isPhoneVerified: true,
        refreshToken: null,
        accessToken: null,
      },
    );
    if (updated.affected !== 1) {
      throw new ConflictException(
        'Le compte a changé pendant la vérification. Recommencez avec un nouveau code.',
      );
    }

    this.logger.log(`PIN changed successfully for user ${userId}`);
  }

  // ==================== Favorite Locations Methods ====================

  async createFavoriteLocation(
    userId: string,
    createDto: CreateFavoriteLocationDto,
  ): Promise<FavoriteLocationResponse> {
    this.logger.log(
      `Creating favorite location for user ${userId}: ${createDto.name}`,
    );

    // Build Point from coordinates
    const point: Point = {
      type: 'Point',
      coordinates: [
        createDto.coordinates.longitude,
        createDto.coordinates.latitude,
      ],
    };

    // If setting as default, unset other defaults of the same type
    if (createDto.isDefault) {
      await this.favoriteLocationRepository.update(
        {
          userId,
          type: createDto.type || FavoriteLocationType.OTHER,
          isDefault: true,
        },
        { isDefault: false },
      );
    }

    const favoriteLocation = this.favoriteLocationRepository.create({
      userId,
      name: createDto.name,
      address: createDto.address,
      point,
      type: createDto.type || FavoriteLocationType.OTHER,
      isDefault: createDto.isDefault || false,
      notes: createDto.notes || null,
    });

    const saved = await this.favoriteLocationRepository.save(favoriteLocation);
    this.logger.log(`Favorite location created successfully: ${saved.id}`);

    return this.mapFavoriteLocationToResponse(saved);
  }

  async findAllFavoriteLocations(
    userId: string,
  ): Promise<FavoriteLocationResponse[]> {
    this.logger.debug(`Fetching favorite locations for user ${userId}`);

    const locations = await this.favoriteLocationRepository.find({
      where: { userId },
      order: { isDefault: 'DESC', createdAt: 'ASC' },
    });

    return locations.map((loc) => this.mapFavoriteLocationToResponse(loc));
  }

  async findFavoriteLocationById(
    userId: string,
    locationId: string,
  ): Promise<FavoriteLocationResponse> {
    const location = await this.favoriteLocationRepository.findOne({
      where: { id: locationId, userId },
    });

    if (!location) {
      this.logger.warn(
        `Favorite location ${locationId} not found for user ${userId}`,
      );
      throw new NotFoundException('Lieu favori non trouvé');
    }

    return this.mapFavoriteLocationToResponse(location);
  }

  async updateFavoriteLocation(
    userId: string,
    locationId: string,
    updateDto: UpdateFavoriteLocationDto,
  ): Promise<FavoriteLocationResponse> {
    this.logger.log(
      `Updating favorite location ${locationId} for user ${userId}`,
    );

    const location = await this.favoriteLocationRepository.findOne({
      where: { id: locationId, userId },
    });

    if (!location) {
      this.logger.warn(
        `Favorite location ${locationId} not found for user ${userId}`,
      );
      throw new NotFoundException('Lieu favori non trouvé');
    }

    // If setting as default, unset other defaults of the same type
    if (updateDto.isDefault === true) {
      const typeToUpdate = updateDto.type || location.type;
      await this.favoriteLocationRepository.update(
        {
          userId,
          id: Not(locationId),
          type: typeToUpdate,
          isDefault: true,
        },
        { isDefault: false },
      );
    }

    // Update point if coordinates are provided
    if (updateDto.coordinates) {
      location.point = {
        type: 'Point',
        coordinates: [
          updateDto.coordinates.longitude,
          updateDto.coordinates.latitude,
        ],
      };
    }

    // Update other fields
    if (updateDto.name !== undefined) location.name = updateDto.name;
    if (updateDto.address !== undefined) location.address = updateDto.address;
    if (updateDto.type !== undefined) location.type = updateDto.type;
    if (updateDto.isDefault !== undefined)
      location.isDefault = updateDto.isDefault;
    if (updateDto.notes !== undefined) location.notes = updateDto.notes;

    const updated = await this.favoriteLocationRepository.save(location);
    this.logger.log(`Favorite location updated successfully: ${updated.id}`);

    return this.mapFavoriteLocationToResponse(updated);
  }

  async deleteFavoriteLocation(
    userId: string,
    locationId: string,
  ): Promise<void> {
    this.logger.log(
      `Deleting favorite location ${locationId} for user ${userId}`,
    );

    const location = await this.favoriteLocationRepository.findOne({
      where: { id: locationId, userId },
    });

    if (!location) {
      this.logger.warn(
        `Favorite location ${locationId} not found for user ${userId}`,
      );
      throw new NotFoundException('Lieu favori non trouvé');
    }

    await this.favoriteLocationRepository.remove(location);
    this.logger.log(`Favorite location deleted successfully: ${locationId}`);
  }

  async getDefaultFavoriteLocation(
    userId: string,
    type?: FavoriteLocationType,
  ): Promise<FavoriteLocationResponse | null> {
    const where: any = { userId, isDefault: true };
    if (type) {
      where.type = type;
    }

    const location = await this.favoriteLocationRepository.findOne({ where });

    return location ? this.mapFavoriteLocationToResponse(location) : null;
  }

  private mapFavoriteLocationToResponse(
    location: FavoriteLocation,
  ): FavoriteLocationResponse {
    const point = location.point as any;
    return {
      id: location.id,
      name: location.name,
      address: location.address,
      coordinates: {
        latitude: point.coordinates[1],
        longitude: point.coordinates[0],
      },
      type: location.type,
      isDefault: location.isDefault,
      notes: location.notes,
      createdAt: location.createdAt,
      updatedAt: location.updatedAt,
    };
  }

  /**
   * Récupère les informations publiques d'un utilisateur (driver ou passager)
   * Ces informations sont destinées à être affichées aux autres utilisateurs
   */
  async getPublicUserInfo(userId: string): Promise<PublicUserInfoDto> {
    this.logger.log(`Fetching public info for user: ${userId}`);

    const user = await this.userRepository.findOne({
      where: { id: userId },
      relations: ['vehicles'],
    });

    if (!user) {
      throw new NotFoundException('Utilisateur non trouvé');
    }

    if (user.status === UserStatus.INACTIVE || !user.isActive) {
      throw new NotFoundException('Utilisateur non trouvé');
    }

    // Calculer les statistiques
    const [tripsAsDriver, bookingsAsPassenger, bookingsAsDriver, completedTripsAsDriver] =
      await Promise.all([
        this.tripRepository.count({ where: { driverId: userId } }),
        this.bookingRepository.count({ where: { passengerId: userId } }),
        this.bookingRepository
          .createQueryBuilder('booking')
          .innerJoin('booking.trip', 'trip')
          .where('trip.driverId = :userId', { userId })
          .getCount(),
        this.tripRepository.count({ where: { driverId: userId, status: TripStatus.COMPLETED } }),
      ]);

    // Calculer la note moyenne et le nombre total de notes
    const ratingStats = await this.ratingRepository
      .createQueryBuilder('rating')
      .select('AVG(rating.rating)', 'average')
      .addSelect('COUNT(rating.id)', 'total')
      .where('rating.ratedUserId = :userId', { userId })
      .getRawOne();

    const averageRating = ratingStats?.average
      ? parseFloat(ratingStats.average)
      : null;
    const totalRatings = ratingStats?.total
      ? parseInt(ratingStats.total, 10)
      : 0;

    // Enrichir la photo de profil avec presigned URL si nécessaire
    const enrichedUser = await this.enrichUserWithPresignedUrls(user);

    // Préparer les véhicules (si driver)
    const premium = await this.subscriptionsService.getPremiumOverview(user.id);
    const vehicles =
      user.role === UserRole.DRIVER && user.vehicles
        ? await Promise.all(
            user.vehicles
              .filter((v) => v.isActive)
              .map(async (vehicle) => {
                let photoUrl = vehicle.photoUrl;
                if (photoUrl) {
                  photoUrl =
                    (await this.fileUploadService.getPresignedUrlIfS3Key(
                      photoUrl,
                    )) || photoUrl;
                }
                return {
                  id: vehicle.id,
                  type: vehicle.type,
                  brand: vehicle.brand,
                  model: vehicle.model,
                  color: vehicle.color,
                  licensePlate: vehicle.licensePlate,
                  photoUrl,
                };
              }),
          )
        : undefined;

    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      profilePicture: enrichedUser.profilePicture,
      role: user.role,
      driverCategory: user.driverCategory ?? null,
      isDriver: user.isDriver,
      isPremium: premium.isPremium,
      premiumBadge: premium.premiumBadgeEnabled,
      status: user.status,
      isEmailVerified: user.isEmailVerified,
      isPhoneVerified: user.isPhoneVerified,
      createdAt: user.createdAt,
      averageRating: averageRating ? Math.round(averageRating * 10) / 10 : null, // Arrondir à 1 décimale
      totalRatings,
      stats: {
        tripsAsDriver,
        completedTripsAsDriver,
        bookingsAsPassenger,
        bookingsAsDriver,
        vehiclesCount: user.vehicles?.filter((v) => v.isActive).length ?? 0,
      },
      vehicles,
    };
  }
}
