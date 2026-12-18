import { assertActiveSuperAdmin } from '../users/privileged-admin.policy';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { KycReviewService } from './kyc-review/kyc-review.service';
import { AdminUserHistoryKind } from './dto/user-history.dto';
import { applyTripLifecycleFilter } from './trip-lifecycle-filter';
import { userHistoryStats } from './user-history-stats';
import { HistoryPageQuery, historyContext, loadHistoryIds, orderHistory } from '../common/history-page';
import { AccountLifecycleService } from '../users/account-lifecycle.service';
import { AdminListOptions, applyAdminList, applyAdminRange, literalSearch } from '../common/pagination/admin-query';
import { In, Point, Repository, SelectQueryBuilder } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { BookingsService } from '../bookings/bookings.service';
import {
  PaymentPurpose,
  PaymentStatus,
  PaymentTransaction,
} from '../payments/entities/payment-transaction.entity';
import { DriverOffer, DriverOfferStatus } from '../trip-requests/entities/driver-offer.entity';
import {
  TripRequest,
  TripRequestStatus,
} from '../trip-requests/entities/trip-request.entity';
import { UpdateTripRequestDto } from '../trip-requests/dto/trip-request.dto';
import { TripRequestsService } from '../trip-requests/trip-requests.service';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { UpdateTripDto } from '../trips/dto/trip.dto';
import { TripsService } from '../trips/trips.service';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { KycDocument, KycProvider, KycStatus } from '../users/entities/kyc-document.entity';
import { AwsKycSession } from '../users/aws-kyc/aws-kyc-session.entity';
import { identityHash } from '../users/aws-kyc/aws-kyc.policy';
import { Vehicle, VehicleType } from '../vehicles/entities/vehicle.entity';
import {
  BACK_OFFICE_USER_ROLES,
  assertSuperAdminRole,
  isAdminRole,
  isBackOfficeRole,
  isSuperAdminRole,
} from '../users/user-role.policy';
import {
  WalletAccount,
  WalletAccountType,
} from '../wallet/entities/wallet-account.entity';
import {
  WalletLedgerEntry,
  WalletLedgerEntryType,
} from '../wallet/entities/wallet-ledger-entry.entity';
import { WalletService } from '../wallet/wallet.service';
import { CreateAdminAccountDto } from './dto/admin-account.dto';
import { provisionAdminAccount } from './admin-account.provisioning';
import {
  AdminUserSegment,
  AdminUserSort,
  adminUserSortExpressions,
  USER_SEARCH_SQL,
  normalizeUserSearch,
  parseAdminUserSegment,
  parseAdminVehicleType,
  parseAdminUserStatus,
  parseAdminUserSort,
  parseRegistrationRange,
  userSearchLikePattern,
} from './dto/admin-users.dto';
import {
  buildUsersSpreadsheet,
  usersSpreadsheetFilename,
} from './users-spreadsheet';
import {
  applyAdminUserSegmentFilter,
  DriverQualification,
  resolveDriverQualification,
} from './qualified-driver';
import { parseKycStatus } from './dto/admin-kyc.dto';
import { activateRequestedDriver } from '../users/driver-activation';
import {
  buildBookingsSpreadsheet,
  buildPaymentsSpreadsheet,
  buildTripRequestsSpreadsheet,
  buildTripsSpreadsheet,
  buildWalletAccountsSpreadsheet,
  buildWalletLedgerSpreadsheet,
} from './admin-spreadsheets';
import type { SpreadsheetFile } from './spreadsheet';
import type { SpreadsheetDownload } from './spreadsheet';
import { streamExport, exportCreatedPages, exportOffsetPages } from './streaming-export';
import { KycEvidenceRepository } from '../users/kyc-evidence/kyc-evidence.repository';
import { adminUserIdentity } from './admin-user-identity';
import { AdminPhoneVerificationDto } from './dto/admin-phone-verification.dto';
import { canonicalAccountPhone } from '../users/phone-identity';

type Coordinates = [number, number] | null;
type WalletAccountWithUser = WalletAccount & { user?: User | null };
type WalletLedgerEntryWithUser = WalletLedgerEntry & { user?: User | null };
type PaymentWithUser = PaymentTransaction & { user?: User | null };
type AdminDriverQualification = DriverQualification & {
  activeVehicleType: VehicleType | null;
};

@Injectable()
export class AdminService {
  @Inject(AccountLifecycleService)
  private readonly accountLifecycle: AccountLifecycleService;
  private readonly logger = new Logger(AdminService.name);
  private readonly maxPageLimit = 200;

  constructor(
    @InjectRepository(User)
    private userRepository: Repository<User>,
    @InjectRepository(KycDocument)
    private kycDocumentRepository: Repository<KycDocument>,
    @InjectRepository(Trip)
    private tripRepository: Repository<Trip>,
    @InjectRepository(Booking)
    private bookingRepository: Repository<Booking>,
    @InjectRepository(PaymentTransaction)
    private paymentRepository: Repository<PaymentTransaction>,
    @InjectRepository(WalletAccount)
    private walletAccountRepository: Repository<WalletAccount>,
    @InjectRepository(WalletLedgerEntry)
    private walletLedgerRepository: Repository<WalletLedgerEntry>,
    @InjectRepository(TripRequest)
    private tripRequestRepository: Repository<TripRequest>,
    @InjectRepository(DriverOffer)
    private driverOfferRepository: Repository<DriverOffer>,
    private readonly tripsService: TripsService,
    private readonly bookingsService: BookingsService,
    private readonly tripRequestsService: TripRequestsService,
    private readonly walletService: WalletService,
    @Optional() private readonly evidence?: KycEvidenceRepository,
    @Optional() private readonly kycReview?: KycReviewService,
  ) {}

  async verifyKyc(
    kycId: string,
    adminId: string,
    approved: boolean,
    reason?: string,
    review?: { operationId?: string; reviewVersion?: string },
  ): Promise<KycDocument | Awaited<ReturnType<KycReviewService['decide']>>> {
    if (typeof approved !== 'boolean' ||
        (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000))) {
      throw new BadRequestException('Décision KYC invalide.');
    }
    this.logger.log(
      `Admin ${adminId} verifying KYC ${kycId} - Approved: ${approved}`,
    );

    await this.ensureAdmin(adminId, 'Only admins can verify KYC');

    const kycDocument = await this.kycDocumentRepository.findOne({
      where: { id: kycId },
      relations: ['user'],
    });

    if (!kycDocument) {
      this.logger.warn(
        `KYC verification failed: KYC document ${kycId} not found`,
      );
      throw new NotFoundException("Document de vérification d’identité introuvable.");
    }

    if (kycDocument.provider === KycProvider.DIDIT) {
      if (!this.kycReview) throw new ServiceUnavailableException('Arbitrage Didit indisponible.');
      return this.kycReview.decide(kycId, adminId, {
        approved,
        reason: reason!,
        operationId: review?.operationId!,
        reviewVersion: review?.reviewVersion!,
      });
    }

    return this.userRepository.manager.transaction(async (manager) => {
      const user = await manager.getRepository(User).findOne({
        where: { id: kycDocument.userId }, lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('Utilisateur introuvable');
      const documents = manager.getRepository(KycDocument);
      const current = await documents.findOne({
        where: { id: kycId }, lock: { mode: 'pessimistic_write' },
      });
      if (!current) throw new NotFoundException('Document de vérification introuvable');
      const latest = await documents.findOne({ where: { userId: user.id }, order: { createdAt: 'DESC', id: 'DESC' } });
      if (latest?.id !== kycId) throw new BadRequestException('Un dossier plus récent doit être examiné.');
      if (approved && current.provider === KycProvider.AWS && current.status !== KycStatus.APPROVED) {
        const session = await manager.getRepository(AwsKycSession).findOne({ where: { kycId }, lock: { mode: 'pessimistic_write' } });
        if (!session || session.state !== 'review' || session.checks.liveness !== 'passed' || !['passed', 'review'].includes(session.checks.face) ||
          identityHash(user.firstName, user.lastName) !== session.identityHash)
          throw new BadRequestException('Les contrôles AWS doivent être terminés et les noms du profil inchangés avant approbation.');
        const [archive] = await manager.query(`SELECT id FROM kyc_evidence_archives WHERE id=$1 AND state='ready' AND "expiresAt" IS NULL AND "objectKey" IS NOT NULL`, [session.archiveId]);
        const [viewed] = await manager.query(`SELECT id FROM kyc_evidence_access_log WHERE "archiveId"=$1 AND "adminId"=$2 AND action='file' LIMIT 1`, [session.archiveId, adminId]);
        if (!archive || !viewed || typeof reason !== 'string' || reason.trim().length < 10)
          throw new BadRequestException('Consultez les preuves puis renseignez une note de contrôle de la pièce RDC autorisée, de sa validité et des noms (10 caractères minimum).');
        await manager.getRepository(AwsKycSession).update(session.id, { reviewNote: reason.trim().slice(0, 1000) });
      }
      const status = approved ? KycStatus.APPROVED : KycStatus.REJECTED;
      // A repeated/concurrent admin decision is not a new identity event.
      let saved = current;
      if (current.status !== status || !current.reviewedBy) {
        // Confirming an existing Didit decision keeps its notification valid
        // and must not produce a second approval push.
        if (current.status !== status || !current.reviewedAt) {
          current.reviewedAt = new Date(
            Math.max(Date.now(), (current.reviewedAt?.getTime() ?? 0) + 1),
          );
        }
        current.status = status;
        if (current.provider === KycProvider.AWS) current.providerMetadata = {
          ...current.providerMetadata, decision: approved ? 'manual_approved' : 'manual_rejected', manualReviewRequired: false,
        };
        current.reviewedBy = adminId;
        current.rejectionReason = approved ? null : reason ?? null;
        saved = await documents.save(current);
      }
      if (user.isActive && ![UserStatus.SUSPENDED, UserStatus.INACTIVE].includes(user.status)) {
        await manager.getRepository(User).update(user.id, {
          status: approved ? UserStatus.ACTIVE : UserStatus.PENDING_KYC,
        });
      }
      await activateRequestedDriver(manager, user.id);
      await this.evidence?.enqueue(manager, saved);
      saved.user = kycDocument.user;
      return saved;
    });
  }

  async recordOfficeKyc(
    userId: string,
    adminId: string,
    approved: boolean,
    reason?: string,
  ): Promise<KycDocument> {
    await this.ensureAdmin(adminId, 'Only admins can verify KYC');
    if (typeof approved !== 'boolean') {
      throw new BadRequestException('Indiquez si le KYC est validé ou rejeté.');
    }
    const note = reason?.trim() ?? '';
    if (note.length < 10 || note.length > 1000) {
      throw new BadRequestException(
        'Décrivez la vérification faite au bureau (10 caractères minimum).',
      );
    }

    return this.userRepository.manager.transaction(async (manager) => {
      const users = manager.getRepository(User);
      const user = await users.findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) {
        throw new NotFoundException('Utilisateur introuvable.');
      }

      const documents = manager.getRepository(KycDocument);
      const latest = await documents.findOne({
        where: { userId },
        order: { createdAt: 'DESC', id: 'DESC' },
      });
      if (latest) {
        throw new BadRequestException(
          'Un dossier KYC existe déjà. Décidez sur ce dossier.',
        );
      }

      const saved = await documents.save(
        documents.create({
          userId,
          provider: KycProvider.LEGACY,
          status: approved ? KycStatus.APPROVED : KycStatus.REJECTED,
          rejectionReason: approved ? null : note,
          reviewedBy: adminId,
          reviewedAt: new Date(),
          providerMetadata: {
            channel: 'bureau',
            decision: approved ? 'office_approved' : 'office_rejected',
            note,
          },
        }),
      );

      if (
        user.isActive &&
        ![UserStatus.SUSPENDED, UserStatus.INACTIVE].includes(user.status)
      ) {
        await users.update(user.id, {
          status: approved ? UserStatus.ACTIVE : UserStatus.PENDING_KYC,
        });
      }
      await activateRequestedDriver(manager, user.id);
      await this.evidence?.enqueue(manager, saved);
      return saved;
    });
  }

  async getPendingKycs(): Promise<KycDocument[]> {
    this.logger.debug('Fetching pending KYC documents');

    const pendingKycs = await this.kycDocumentRepository.find({
      where: { status: KycStatus.PENDING },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });

    this.logger.debug(`Found ${pendingKycs.length} pending KYC documents`);
    return pendingKycs.map((kycDocument) =>
      this.sanitizeKycDocument(kycDocument),
    ) as KycDocument[];
  }

  async getKycDocuments(
    page: number = 1,
    limit: number = 25,
    status?: string,
    search?: string,
    options: AdminListOptions = {},
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const statusFilter = parseKycStatus(status);
    this.logger.debug(
      `Fetching KYC history - Page: ${pageNumber}, Limit: ${pageSize}, Status: ${statusFilter ?? 'all'}`,
    );

    const query = applyAdminList(this.createKycListQuery(statusFilter, search), 'kyc', options);
    const [documents, total] = await query
      .skip((pageNumber - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return {
      documents: documents.map((document) => this.sanitizeKycDocument(document)),
      total,
      page: pageNumber,
      limit: pageSize,
    };
  }

  async getKycDocument(kycId: string) {
    const kycDocument = await this.kycDocumentRepository.findOne({
      where: { id: kycId },
      relations: ['user'],
    });
    if (!kycDocument) {
      throw new NotFoundException("Document de vérification d’identité introuvable.");
    }
    return this.sanitizeKycDocument(kycDocument);
  }

  async getAllUsers(
    page: number = 1,
    limit: number = 10,
    role?: string,
    registeredFrom?: string,
    registeredTo?: string,
    search?: string,
    vehicleType?: string,
    status?: string,
    sortBy?: string,
    sortOrder?: string,
  ): Promise<{ users: Array<Record<string, unknown>>; total: number }> {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const roleFilter = parseAdminUserSegment(role);
    const vehicleTypeFilter = parseAdminVehicleType(vehicleType);
    const statusFilter = parseAdminUserStatus(status);
    const sort = parseAdminUserSort(sortBy, sortOrder);
    const registered = parseRegistrationRange(registeredFrom, registeredTo);
    this.logger.debug(
      `Fetching all users - Page: ${pageNumber}, Limit: ${pageSize}, Role: ${roleFilter ?? 'all'}`,
    );

    const query = this.applyUsersListOrder(
      this.createUsersListQuery(roleFilter, registered, search, vehicleTypeFilter, statusFilter),
      sort,
    )
      .skip((pageNumber - 1) * pageSize)
      .take(pageSize);

    const [users, total] = await query.getManyAndCount();
    this.logger.debug(`Fetched ${users.length} users (total: ${total})`);
    return {
      users: await this.serializeUsersWithDriverQualification(
        users, vehicleTypeFilter,
      ),
      total,
    };
  }

  async exportUsersXls(
    role?: string,
    registeredFrom?: string,
    registeredTo?: string,
    search?: string,
    vehicleType?: string,
    status?: string,
    sortBy?: string,
    sortOrder?: string,
  ): Promise<SpreadsheetDownload> {
    const roleFilter = parseAdminUserSegment(role);
    const vehicleTypeFilter = parseAdminVehicleType(vehicleType);
    const statusFilter = parseAdminUserStatus(status);
    const sort = parseAdminUserSort(sortBy, sortOrder);
    const registered = parseRegistrationRange(registeredFrom, registeredTo);
    this.logger.debug(
      `Exporting users spreadsheet - Role: ${roleFilter ?? 'all'}`,
    );

    const query = this.applyUsersListOrder(
      this.createUsersListQuery(roleFilter, registered, search, vehicleTypeFilter, statusFilter),
      sort,
    );
    const filename = usersSpreadsheetFilename(roleFilter);
    return streamExport(exportOffsetPages(query, 'user'), async users => ({
      buffer: buildUsersSpreadsheet(await this.serializeUsersWithDriverQualification(users, vehicleTypeFilter)),
      filename,
      contentType: 'application/vnd.ms-excel; charset=utf-8',
    }));
  }

  async getMarketingStats(actorId: string) {
    const actor = await this.userRepository.findOne({ where: { id: actorId } });
    if (!actor || !isBackOfficeRole(actor.role)) {
      throw new ForbiddenException('Action réservée au back-office');
    }

    const now = new Date();
    const [users, trips, tripRequests, subscriptionRows] = await Promise.all([
      this.userRepository.count({
        where: { role: In([UserRole.PASSENGER, UserRole.DRIVER]) },
      }),
      this.tripRepository.count(),
      this.tripRequestRepository.count(),
      this.userRepository.manager.query(
        `SELECT COUNT(*)::int AS count
         FROM subscriptions
         WHERE plan = 'pro'
           AND status = 'active'
           AND "endDate" > $1`,
        [now],
      ),
    ]);
    const subscriptions = Number(subscriptionRows?.[0]?.count ?? 0);

    return { users, trips, subscriptions, tripRequests };
  }

  async getUserStats(): Promise<{
    totalUsers: number;
    drivers: number;
    passengers: number;
  }> {
    const [totalUsers, drivers] = await Promise.all([
      this.userRepository
        .createQueryBuilder('user')
        .where('user.role NOT IN (:...adminRoles)', {
          adminRoles: [...BACK_OFFICE_USER_ROLES],
        })
        .getCount(),
      applyAdminUserSegmentFilter(
        this.userRepository.createQueryBuilder('user'),
        'driver',
      ).getCount(),
    ]);

    return {
      totalUsers,
      drivers,
      passengers: Math.max(totalUsers - drivers, 0),
    };
  }

  async getAdminAccounts(
    adminId: string,
    page: number = 1,
    limit: number = 25,
  ) {
    await this.ensureSuperAdmin(
      adminId,
      'Only super admins can list back-office accounts',
    );
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);

    const [accounts, total] = await this.userRepository.findAndCount({
      where: { role: In([...BACK_OFFICE_USER_ROLES]) },
      skip: (pageNumber - 1) * pageSize,
      take: pageSize,
      order: { createdAt: 'DESC' },
    });

    return {
      accounts: accounts.map((account) => this.serializeAdminAccount(account)),
      total,
      page: pageNumber,
      limit: pageSize,
    };
  }

  async createAdminAccount(
    adminId: string,
    dto: CreateAdminAccountDto,
  ) {
    const actor = await this.ensureAdmin(
      adminId,
      'Seul un administrateur peut créer un compte marketeur.',
    );
    const requestedRole = dto.role ?? UserRole.ADMIN;
    if (![UserRole.ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER].includes(requestedRole)) {
      throw new BadRequestException("Rôle de compte non autorisé.");
    }
    if (requestedRole === UserRole.MARKETING_MANAGER) assertActiveSuperAdmin(actor);
    if (requestedRole !== UserRole.MARKETER && !isSuperAdminRole(actor.role)) {
      throw new ForbiddenException(
        'Seul un super administrateur peut créer ce type de compte.',
      );
    }

    try {
      const admin = await this.userRepository.manager.transaction(
        async (manager) =>
          provisionAdminAccount(manager.getRepository(User), {
            phone: dto.phone,
            firstName: dto.firstName,
            lastName: dto.lastName,
            password: dto.defaultPassword,
            role: requestedRole,
            passwordChangeRequired: true,
            isPhoneVerified: false,
            // Account creation must never take over an existing customer's
            // credentials, even when the caller is a super administrator.
            existingAccountStrategy: 'reject',
            lockExistingAccount: true,
          }),
      );

      this.logger.warn(
        `${actor.role} ${adminId} created ${requestedRole} account ${admin.id}`,
      );

      return this.serializeAdminAccount(admin);
    } catch (error) {
      if (error instanceof Error) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  async deactivateAdminAccount(actorId: string, userId: string) {
    const account = await this.findManagedAdminAccount(actorId, userId);

    const saved = await this.accountLifecycle.deactivate(account.id, UserStatus.SUSPENDED);

    this.logger.warn(
      `Super admin ${actorId} deactivated admin account ${userId}`,
    );
    return this.serializeAdminAccount(saved);
  }

  async activateAdminAccount(actorId: string, userId: string) {
    const account = await this.findManagedAdminAccount(actorId, userId);

    account.status = UserStatus.ACTIVE;
    account.isActive = true;
    const saved = await this.userRepository.save(account);

    this.logger.warn(
      `Super admin ${actorId} reactivated admin account ${userId}`,
    );
    return this.serializeAdminAccount(saved);
  }

  async resetAdminAccountPassword(
    actorId: string,
    userId: string,
    newPassword: string,
  ) {
    const account = await this.findManagedAdminAccount(actorId, userId);
    const password = newPassword.trim();
    if (password.length < 8 || password.length > 128) {
      throw new BadRequestException(
        'Le mot de passe doit contenir entre 8 et 128 caractères',
      );
    }

    account.password = await bcrypt.hash(password, 12);
    account.passwordChangeRequired = true;
    account.accessToken = null;
    account.refreshToken = null;
    account.fcmToken = null;
    const saved = await this.userRepository.save(account);

    this.logger.warn(
      `Super admin ${actorId} reset password for admin account ${userId}`,
    );
    return this.serializeAdminAccount(saved);
  }

  async getWalletAccounts(
    page: number = 1,
    limit: number = 25,
    search?: string,
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const query = this.createWalletAccountsQuery(search);

    const [accounts, total] = await query
      .orderBy('account.updatedAt', 'DESC')
      .skip((pageNumber - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const rawSummary = await this.walletAccountRepository
      .createQueryBuilder('account')
      .select('COUNT(account.id)', 'accounts')
      .addSelect('COALESCE(SUM(account.balance), 0)', 'totalBalance')
      .addSelect(
        'COUNT(account.id) FILTER (WHERE account.balance > 0)',
        'positiveBalances',
      )
      .addSelect(
        'COUNT(account.id) FILTER (WHERE account.balance < 0)',
        'negativeBalances',
      )
      .where('account.type = :accountType', {
        accountType: WalletAccountType.POINTS,
      })
      .getRawOne<{
        accounts: string;
        totalBalance: string;
        positiveBalances: string;
        negativeBalances: string;
      }>();

    return {
      accounts: (accounts as WalletAccountWithUser[]).map((account) =>
        this.serializeWalletAccount(account),
      ),
      total,
      page: pageNumber,
      limit: pageSize,
      summary: {
        accounts: Number(rawSummary?.accounts ?? 0),
        totalBalance: Number(rawSummary?.totalBalance ?? 0),
        positiveBalances: Number(rawSummary?.positiveBalances ?? 0),
        negativeBalances: Number(rawSummary?.negativeBalances ?? 0),
        currency: 'PTS',
      },
    };
  }

  async getWalletLedger(
    page: number = 1,
    limit: number = 25,
    search?: string,
    requestedType?: string,
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const query = this.createWalletLedgerQuery(search, requestedType);

    const [entries, total] = await query
      .orderBy('entry.createdAt', 'DESC')
      .skip((pageNumber - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return {
      entries: (entries as WalletLedgerEntryWithUser[]).map((entry) =>
        this.serializeWalletLedgerEntry(entry),
      ),
      total,
      page: pageNumber,
      limit: pageSize,
    };
  }

  async exportWalletAccountsXls(search?: string): Promise<SpreadsheetDownload> {
    const query = this.createWalletAccountsQuery(search)
      .orderBy('account.updatedAt', 'DESC').addOrderBy('account.id', 'DESC');
    return streamExport(exportOffsetPages(query, 'account'), accounts => buildWalletAccountsSpreadsheet(
      (accounts as WalletAccountWithUser[]).map((account) =>
        this.serializeWalletAccount(account),
      ),
    ));
  }

  async exportWalletLedgerXls(
    search?: string,
    requestedType?: string,
  ): Promise<SpreadsheetDownload> {
    const query = this.createWalletLedgerQuery(search, requestedType);
    return streamExport(exportCreatedPages(query, 'entry'), entries => buildWalletLedgerSpreadsheet(
      (entries as WalletLedgerEntryWithUser[]).map((entry) =>
        this.serializeWalletLedgerEntry(entry),
      ),
    ));
  }

  async getAllPayments(
    page: number = 1,
    limit: number = 25,
    status?: string,
    purpose?: string,
    search?: string,
    options: AdminListOptions = {},
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const query = applyAdminList(this.createPaymentsQuery(status, purpose, search), 'payment', options,
      ['createdAt', 'updatedAt', 'paidAt', 'status', 'amount', 'reference', 'provider']);
    const [payments, total] = await query
      .skip((pageNumber - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return {
      payments: (payments as PaymentWithUser[]).map((payment) =>
        this.serializeAdminPayment(payment),
      ),
      total,
      page: pageNumber,
      limit: pageSize,
      summary: await this.summarizePayments(status, purpose, search, options),
      source: 'admin-api',
    };
  }

  async exportPaymentsXls(
    status?: string,
    purpose?: string,
    search?: string,
  ): Promise<SpreadsheetDownload> {
    const query = this.createPaymentsQuery(status, purpose, search);
    return streamExport(exportCreatedPages(query, 'payment'), payments => buildPaymentsSpreadsheet(
      (payments as PaymentWithUser[]).map((payment) =>
        this.serializeAdminPayment(payment),
      ),
    ));
  }

  async getUserWallet(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Utilisateur introuvable');
    const [account, entries] = await Promise.all([
      this.walletAccountRepository.findOne({ where: { userId, type: WalletAccountType.POINTS } }),
      this.walletLedgerRepository.find({ where: { userId }, order: { createdAt: 'DESC' }, take: 20 }),
    ]);
    return {
      account: account ? this.serializeWalletAccount({ ...account, user }) : null,
      balance: Number(account?.balance ?? 0),
      entries: entries.map((entry) => this.serializeWalletLedgerEntry(entry)),
    };
  }

  async adjustWallet(
    adminId: string,
    userId: string,
    amount: number,
    reason: string,
    requestId: string,
  ) {
    await this.ensureAdmin(
      adminId,
      'Only admins can adjust a wallet balance',
    );
    const account = await this.walletService.applyAdminAdjustment(
      adminId,
      userId,
      amount,
      reason,
      requestId,
    );
    const user = await this.userRepository.findOne({ where: { id: userId } });
    return this.serializeWalletAccount({ ...account, user });
  }

  async getUserDetails(userId: string, view?: 'summary') {
    this.logger.debug(`Fetching admin user details for ${userId}`);

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException("Utilisateur introuvable.");
    }

    if (view === 'summary') {
      const stats = await userHistoryStats(this.userRepository.manager, userId);
      const documents = await this.kycDocumentRepository.find({ where: { userId }, order: { createdAt: 'DESC', id: 'DESC' }, take: 8 });
      return { user: (await this.serializeUsersWithDriverQualification([user]))[0], stats,
        trips: [], bookingsAsPassenger: [], bookingsAsDriver: [], payments: [], tripRequests: [],
        kycDocuments: documents.map(document => this.sanitizeKycDocument(document)), historiesDeferred: true };
    }

    const [
      trips,
      bookingsAsPassenger,
      bookingsAsDriver,
      payments,
      tripRequests,
    ] = await Promise.all([
      this.tripRepository.find({
        where: { driverId: userId },
        relations: ['driver', 'vehicle', 'bookings', 'bookings.passenger'],
        order: { createdAt: 'DESC' },
      }),
      this.bookingRepository.find({
        where: { passengerId: userId },
        relations: ['passenger', 'trip', 'trip.driver', 'paymentTransaction'],
        order: { createdAt: 'DESC' },
      }),
      this.bookingRepository
        .createQueryBuilder('booking')
        .leftJoinAndSelect('booking.passenger', 'passenger')
        .leftJoinAndSelect('booking.trip', 'trip')
        .leftJoinAndSelect('trip.driver', 'driver')
        .leftJoinAndSelect('booking.paymentTransaction', 'paymentTransaction')
        .where('trip.driverId = :userId', { userId })
        .orderBy('booking.createdAt', 'DESC')
        .getMany(),
      this.paymentRepository.find({
        where: { userId },
        order: { createdAt: 'DESC' },
      }),
      this.tripRequestRepository.find({
        where: { passengerId: userId },
        order: { createdAt: 'DESC' },
      }),
    ]);

    const detailedTripRequests = await this.tripRequestsService.findForAdminBatch(tripRequests.map(r => r.id));

    return {
      user: (await this.serializeUsersWithDriverQualification([user]))[0],
      trips: trips.map((trip) => this.sanitizeTrip(trip, true)),
      bookingsAsPassenger: bookingsAsPassenger.map((booking) =>
        this.sanitizeBooking(booking),
      ),
      bookingsAsDriver: bookingsAsDriver.map((booking) =>
        this.sanitizeBooking(booking),
      ),
      payments: payments.map((payment) => this.sanitizePayment(payment)),
      tripRequests: detailedTripRequests,
      kycDocuments: (
        await this.kycDocumentRepository.find({
          where: { userId },
          order: { createdAt: 'DESC', id: 'DESC' },
          take: 8,
        })
      ).map((document) => this.sanitizeKycDocument(document)),
      stats: {
        trips: trips.length,
        bookingsAsPassenger: bookingsAsPassenger.length,
        bookingsAsDriver: bookingsAsDriver.length,
        payments: payments.length,
        tripRequests: tripRequests.length,
        succeededPaymentsAmount: payments
          .filter((payment) => payment.status === 'succeeded')
          .reduce((sum, payment) => sum + Number(payment.amount || 0), 0),
      },
    };
  }

  async getUserHistory(userId: string, kind: AdminUserHistoryKind, options: HistoryPageQuery = {}) {
    if (!await this.userRepository.existsBy({ id: userId })) throw new NotFoundException('Utilisateur introuvable.');
    // Bind cursors to this user and section; never accept SQL identifiers from input.
    const context = historyContext({ ...options, search: `${userId}:${kind}` }, 'admin-user-history');
    const base = kind === AdminUserHistoryKind.TRIPS ? this.tripRepository.createQueryBuilder('entry').where('entry.driverId=:userId')
      : kind === AdminUserHistoryKind.PAYMENTS ? this.paymentRepository.createQueryBuilder('entry').where('entry.userId=:userId')
      : kind === AdminUserHistoryKind.REQUESTS ? this.tripRequestRepository.createQueryBuilder('entry').where('entry.passengerId=:userId')
      : this.bookingRepository.createQueryBuilder('entry').where(kind === AdminUserHistoryKind.DRIVER_BOOKINGS
        ? 'EXISTS (SELECT 1 FROM trips t WHERE t.id=entry."tripId" AND t."driverId"=:userId)' : 'entry.passengerId=:userId');
    base.setParameter('userId', userId).andWhere('entry."createdAt" <= :asOf', { asOf: new Date(context.asOf) });
    const total = await base.clone().getCount();
    const page = await loadHistoryIds(base as any, options, context, 'entry.id', 'entry."createdAt"');
    let data: any[] = [];
    if (page.ids.length) {
      if (kind === AdminUserHistoryKind.TRIPS) data = orderHistory(page.ids, await this.tripRepository.find({ where: { id: In(page.ids), driverId: userId }, relations: ['driver', 'vehicle', 'bookings', 'bookings.passenger'] })).map(trip => this.sanitizeTrip(trip, true));
      else if (kind === AdminUserHistoryKind.PAYMENTS) data = orderHistory(page.ids, await this.paymentRepository.find({ where: { id: In(page.ids), userId } })).map(payment => this.sanitizePayment(payment));
      else if (kind === AdminUserHistoryKind.REQUESTS) data = orderHistory(page.ids, await this.tripRequestsService.findForAdminBatch(page.ids));
      else data = orderHistory(page.ids, await this.bookingRepository.find({ where: { id: In(page.ids) }, relations: ['passenger', 'trip', 'trip.driver', 'paymentTransaction'] })).map(booking => this.sanitizeBooking(booking));
    }
    return { data, total, nextCursor: page.nextCursor };
  }

  async verifyUserPhone(
    userId: string,
    adminId: string,
    input: AdminPhoneVerificationDto,
  ) {
    const actor = await this.ensureAdmin(adminId, 'Action réservée aux administrateurs.');
    if (!actor.isActive || actor.status === UserStatus.SUSPENDED || actor.status === UserStatus.INACTIVE) {
      throw new ForbiddenException('Compte administrateur inactif.');
    }
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 10 || reason.length > 300) {
      throw new BadRequestException('Décrivez le contrôle du numéro (10 à 300 caractères).');
    }
    const phone = canonicalAccountPhone(input.phone);
    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('Utilisateur introuvable.');
    if (isBackOfficeRole(user.role)) {
      assertSuperAdminRole(actor.role, 'Seul un super administrateur peut valider le téléphone d’un compte back-office.');
    }
    if (!user.phone) throw new BadRequestException('Ce compte ne possède aucun numéro de téléphone.');
    if (canonicalAccountPhone(user.phone) !== phone) {
      throw new ConflictException('Le numéro du compte a changé. Rechargez la fiche avant de le valider.');
    }
    const result = { userId: user.id, phone: user.phone, isPhoneVerified: true as const };
    if (user.isPhoneVerified) return result;

    // Approve only the exact phone and role that were checked. Never save a stale
    // User entity: it could restore a phone, PIN or status changed concurrently.
    const update = await this.userRepository.update(
      { id: user.id, phone: user.phone, role: user.role, isPhoneVerified: false },
      { isPhoneVerified: true },
    );
    if (update.affected !== 1) {
      const current = await this.userRepository.findOne({ where: { id: userId } });
      if (current?.phone === user.phone && current.role === user.role && current.isPhoneVerified) return result;
      throw new ConflictException('Le compte a changé. Rechargez la fiche avant de valider le numéro.');
    }
    this.logger.warn({
      event: 'admin.phone.manually_verified',
      actorUserId: adminId,
      targetUserId: user.id,
      reason,
    });
    return result;
  }

  async suspendUser(userId: string, adminId: string) {
    this.logger.warn(`Admin ${adminId} suspending user ${userId}`);

    const admin = await this.ensureAdmin(adminId, 'Only admins can suspend users');

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      this.logger.warn(`User suspension failed: User ${userId} not found`);
      throw new NotFoundException("Utilisateur introuvable.");
    }
    if (user.id === adminId) {
      throw new BadRequestException(
        'Un administrateur ne peut pas suspendre son propre compte',
      );
    }
    if ((isAdminRole(user.role) || user.role === UserRole.MARKETING_MANAGER) && !isSuperAdminRole(admin.role)) {
      throw new ForbiddenException(
        'Seul un super administrateur peut suspendre un compte administrateur',
      );
    }

    const suspendedUser = await this.accountLifecycle.deactivate(user.id, UserStatus.SUSPENDED);

    this.logger.warn(`User ${userId} suspended by admin ${adminId}`);
    return {
      ...this.sanitizeUser(suspendedUser),
      ...adminUserIdentity(suspendedUser),
    };
  }

  async activateUser(userId: string, adminId: string) {
    this.logger.log(`Admin ${adminId} activating user ${userId}`);

    const admin = await this.ensureAdmin(adminId, 'Only admins can activate users');

    const user = await this.userRepository.findOne({ where: { id: userId } });
    if (!user) {
      this.logger.warn(`User activation failed: User ${userId} not found`);
      throw new NotFoundException("Utilisateur introuvable.");
    }
    if (user.deletedAt) {
      throw new BadRequestException({
        code: 'DELETED_ACCOUNT_CANNOT_BE_REACTIVATED',
        message: 'Un compte supprimé ne peut pas être réactivé. La réutilisation du numéro dépend de l’origine de sa suppression.',
      });
    }
    if ((isAdminRole(user.role) || user.role === UserRole.MARKETING_MANAGER) && !isSuperAdminRole(admin.role)) {
      throw new ForbiddenException(
        'Seul un super administrateur peut reactiver un compte administrateur',
      );
    }

    user.status = UserStatus.ACTIVE;
    user.isActive = true;
    const activatedUser = await this.userRepository.save(user);

    this.logger.log(`User ${userId} activated by admin ${adminId}`);
    return {
      ...this.sanitizeUser(activatedUser),
      ...adminUserIdentity(activatedUser),
    };
  }

  async getAllTrips(
    page: number = 1,
    limit: number = 10,
    options: AdminListOptions & { search?: string; status?: string; lifecycleStatus?: string } = {},
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    this.logger.debug(
      `Fetching all trips - Page: ${pageNumber}, Limit: ${pageSize}`,
    );

    const query = this.tripRepository.createQueryBuilder('trip')
      .leftJoinAndSelect('trip.driver', 'driver')
      .leftJoinAndSelect('trip.vehicle', 'vehicle')
      .leftJoinAndSelect('trip.bookings', 'booking')
      .leftJoinAndSelect('booking.passenger', 'passenger');
    if (options.status && options.status !== 'all') {
      if (!Object.values(TripStatus).includes(options.status as TripStatus)) throw new BadRequestException('Statut de trajet invalide');
      query.andWhere('trip.status = :status', { status: options.status });
    }
    applyTripLifecycleFilter(query, options.lifecycleStatus);
    if (options.search !== undefined) {
      if (typeof options.search !== 'string' || options.search.length > 160) throw new BadRequestException('Recherche invalide');
      const term = options.search.trim();
      if (term) query.andWhere(`(CAST(trip.id AS text) ILIKE :tripSearch OR trip.departureLocation ILIKE :tripSearch
        OR trip.arrivalLocation ILIKE :tripSearch OR CONCAT_WS(' ', driver.firstName, driver.lastName) ILIKE :tripSearch
        OR driver.phone ILIKE :tripSearch)`, { tripSearch: literalSearch(term) });
    }
    applyAdminList(query, 'trip', options, ['createdAt', 'updatedAt', 'departureDate', 'completedAt', 'status', 'pricePerSeat', 'departureLocation', 'arrivalLocation']);
    const [trips, total] = await query.skip((pageNumber - 1) * pageSize).take(pageSize).getManyAndCount();

    this.logger.debug(`Fetched ${trips.length} trips (total: ${total})`);
    return { trips: trips.map((trip) => this.sanitizeTrip(trip, true)), total, page: pageNumber, limit: pageSize };
  }

  async exportTripsXls(): Promise<SpreadsheetDownload> {
    const query = this.tripRepository.createQueryBuilder('trip')
      .leftJoinAndSelect('trip.driver', 'driver');
    return streamExport(exportCreatedPages(query, 'trip'), rows =>
      buildTripsSpreadsheet(rows.map(trip => this.sanitizeTrip(trip, false)!)));
  }

  async updateTrip(tripId: string, adminId: string, updateTripDto: UpdateTripDto) {
    await this.ensureAdmin(adminId, 'Only admins can update trips');
    const trip = await this.findTripOrFail(tripId);

    this.logger.warn(`Admin ${adminId} updating trip ${tripId}`);
    return this.tripsService.update(tripId, trip.driverId, updateTripDto);
  }

  async deactivateTrip(tripId: string, adminId: string) {
    return this.updateTrip(tripId, adminId, {
      status: TripStatus.CANCELLED,
    } as UpdateTripDto);
  }

  async deleteTrip(tripId: string, adminId: string): Promise<void> {
    await this.ensureAdmin(adminId, 'Only admins can delete trips');
    const trip = await this.findTripOrFail(tripId);

    this.logger.warn(`Admin ${adminId} deleting trip ${tripId}`);
    await this.tripsService.remove(tripId, trip.driverId);
  }

  async getAllBookings(
    page: number = 1,
    limit: number = 10,
    status?: BookingStatus | string,
    options: AdminListOptions = {},
    search?: string,
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const query = this.bookingsAdminQuery(status, search);
    applyAdminList(query, 'booking', options, ['createdAt', 'updatedAt', 'status', 'totalPrice', 'numberOfSeats']);
    const [bookings, total] = await query.skip((pageNumber - 1) * pageSize).take(pageSize).getManyAndCount();

    return {
      bookings: bookings.map((booking) => this.sanitizeBooking(booking)),
      total,
      page: pageNumber,
      limit: pageSize,
    };
  }

  private bookingsAdminQuery(status?: BookingStatus | string, search?: string) {
    if (search !== undefined && (typeof search !== 'string' || search.length > 160 || search.includes('\0'))) {
      throw new BadRequestException('La recherche doit être un texte de 160 caractères maximum.');
    }
    const statusFilter = this.normalizeBookingStatus(status);
    const query = this.bookingRepository.createQueryBuilder('booking')
      .leftJoinAndSelect('booking.passenger', 'passenger').leftJoinAndSelect('booking.trip', 'trip')
      .leftJoinAndSelect('trip.driver', 'driver').leftJoinAndSelect('booking.paymentTransaction', 'payment');
    if (statusFilter) query.andWhere('booking.status = :status', { status: statusFilter });
    if (search?.trim()) {
      // Shared by the paginated list and full export; nullable profile fields
      // are handled by SQL, and wildcard characters remain literal input.
      query.andWhere(
        "(concat_ws(' ', passenger.firstName, passenger.lastName) ILIKE :bookingSearch OR passenger.phone ILIKE :bookingSearch)",
        { bookingSearch: literalSearch(search.trim()) },
      );
    }
    return query;
  }

  async exportBookingsXls(status?: BookingStatus | string, search?: string): Promise<SpreadsheetDownload> {
    const query = this.bookingsAdminQuery(status, search);
    return streamExport(exportCreatedPages(query, 'booking'), rows =>
      buildBookingsSpreadsheet(rows.map(booking => this.sanitizeBooking(booking))));
  }

  async acceptBooking(bookingId: string, adminId: string) {
    await this.ensureAdmin(adminId, 'Only admins can accept bookings');
    const booking = await this.findBookingOrFail(bookingId);

    if (!booking.trip?.driverId) {
      throw new BadRequestException("Aucun conducteur n’est associé à cette réservation.");
    }

    this.logger.warn(`Admin ${adminId} accepting booking ${bookingId}`);
    const accepted = await this.bookingsService.acceptBooking(
      bookingId,
      booking.trip.driverId,
    );
    return this.sanitizeBooking(accepted);
  }

  async rejectBooking(bookingId: string, adminId: string, reason?: string) {
    await this.ensureAdmin(adminId, 'Only admins can reject bookings');
    const booking = await this.findBookingOrFail(bookingId);

    if (!booking.trip?.driverId) {
      throw new BadRequestException("Aucun conducteur n’est associé à cette réservation.");
    }

    this.logger.warn(`Admin ${adminId} rejecting booking ${bookingId}`);
    const rejected = await this.bookingsService.rejectBooking(
      bookingId,
      booking.trip.driverId,
      reason?.trim() || 'Rejet effectué par un administrateur',
    );
    return this.sanitizeBooking(rejected);
  }

  async cancelBooking(bookingId: string, adminId: string) {
    await this.ensureAdmin(adminId, 'Only admins can cancel bookings');

    this.logger.warn(`Admin ${adminId} cancelling booking ${bookingId}`);
    await this.bookingsService.cancelAsAdmin(bookingId, adminId);

    const updated = await this.findBookingOrFail(bookingId);
    return this.sanitizeBooking(updated);
  }

  async getAllTripRequests(
    page: number = 1,
    limit: number = 50,
    status?: string,
    options: AdminListOptions = {},
  ) {
    const { pageNumber, pageSize } = this.normalizePagination(page, limit);
    const statusFilter = this.normalizeTripRequestStatus(status);

    const query = this.tripRequestRepository.createQueryBuilder('request');
    if (statusFilter) query.andWhere('request.status = :status', { status: statusFilter });
    applyAdminList(query, 'request', options, ['createdAt', 'updatedAt', 'status', 'departureDateMin', 'departureDateMax', 'maxPricePerSeat']);
    const [tripRequests, total] = await query.skip((pageNumber - 1) * pageSize).take(pageSize).getManyAndCount();

    const sanitizedRequests = await this.tripRequestsService.findForAdminBatch(tripRequests.map(r => r.id));

    return {
      tripRequests: sanitizedRequests,
      total,
      page: pageNumber,
      limit: pageSize,
    };
  }

  async exportTripRequestsXls(status?: string): Promise<SpreadsheetDownload> {
    const statusFilter = this.normalizeTripRequestStatus(status);
    const query = this.tripRequestRepository.createQueryBuilder('request')
      .leftJoinAndSelect('request.passenger', 'passenger')
      .loadRelationCountAndMap('request.driverOffersCount', 'request.driverOffers');
    if (statusFilter) query.andWhere('request.status = :status', { status: statusFilter });
    return streamExport(exportCreatedPages(query, 'request'), tripRequests => buildTripRequestsSpreadsheet(
      tripRequests.map((tripRequest) => ({
        id: tripRequest.id,
        departureLocation: tripRequest.departureLocation,
        arrivalLocation: tripRequest.arrivalLocation,
        departureDateMin: tripRequest.departureDateMin,
        departureDateMax: tripRequest.departureDateMax,
        numberOfSeats: tripRequest.numberOfSeats,
        maxPricePerSeat: tripRequest.maxPricePerSeat,
        paymentMode: tripRequest.paymentMode,
        status: tripRequest.status,
        createdAt: tripRequest.createdAt,
        passenger: this.sanitizeUser(tripRequest.passenger),
        driverOffersCount: (tripRequest as TripRequest & { driverOffersCount: number }).driverOffersCount ?? 0,
      })),
    ));
  }

  async getTripRequest(tripRequestId: string) {
    const tripRequest = await this.findTripRequestOrFail(tripRequestId);
    return this.tripRequestsService.findOne(tripRequest.id, tripRequest.passengerId);
  }

  async updateTripRequest(
    tripRequestId: string,
    adminId: string,
    updateTripRequestDto: UpdateTripRequestDto,
  ) {
    await this.ensureAdmin(adminId, 'Only admins can update trip requests');
    const tripRequest = await this.findTripRequestOrFail(tripRequestId);

    this.logger.warn(`Admin ${adminId} updating trip request ${tripRequestId}`);
    return this.tripRequestsService.update(
      tripRequest.passengerId,
      tripRequestId,
      updateTripRequestDto,
      adminId,
    );
  }

  async deactivateTripRequest(tripRequestId: string, adminId: string) {
    await this.ensureAdmin(adminId, 'Only admins can deactivate trip requests');
    const tripRequest = await this.findTripRequestOrFail(tripRequestId);

    this.logger.warn(
      `Admin ${adminId} deactivating trip request ${tripRequestId}`,
    );
    if (![TripRequestStatus.CANCELLED, TripRequestStatus.EXPIRED].includes(tripRequest.status)) {
      await this.tripRequestsService.cancel(tripRequest.passengerId, tripRequestId);
    }

    return this.getTripRequest(tripRequestId);
  }

  async deleteTripRequest(tripRequestId: string, adminId: string): Promise<void> {
    await this.ensureAdmin(adminId, 'Only admins can delete trip requests');
    await this.tripRequestRepository.manager.transaction(async manager => {
      const requests = manager.getRepository(TripRequest);
      const request = await requests.findOne({
        where: { id: tripRequestId }, lock: { mode: 'pessimistic_write' },
      });
      if (!request) throw new NotFoundException('Demande de trajet introuvable.');
      if (![TripRequestStatus.CANCELLED, TripRequestStatus.EXPIRED].includes(request.status)) {
        throw new ConflictException('Désactivez la demande avant de la supprimer.');
      }
      const activeOffer = await manager.withRepository(this.driverOfferRepository).exists({
        where: { tripRequestId, status: In([DriverOfferStatus.PENDING, DriverOfferStatus.ACCEPTED]) },
      });
      if (activeOffer || (request.tripId && await manager.getRepository(Booking).exists({
        where: {
          tripId: request.tripId, passengerId: request.passengerId,
          status: In([BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.BOARDING_UNCERTAIN]),
        },
      }))) {
        throw new ConflictException('Une offre ou une réservation active reste liée à cette demande.');
      }
      const result = await requests.softDelete({ id: tripRequestId, status: request.status });
      if (result.affected !== 1) throw new ConflictException('La demande a changé.');
    });
    this.logger.warn(`Admin ${adminId} archived trip request ${tripRequestId}`);
  }

  private async ensureAdmin(adminId: string, message: string): Promise<User> {
    const admin = await this.userRepository.findOne({ where: { id: adminId } });
    if (!admin || !isAdminRole(admin.role)) {
      this.logger.warn(`Admin action failed: User ${adminId} is not an admin`);
      throw new ForbiddenException(message);
    }
    return admin;
  }

  private async ensureSuperAdmin(
    adminId: string,
    message: string,
  ): Promise<User> {
    const admin = await this.ensureAdmin(adminId, message);
    assertSuperAdminRole(admin.role, message);
    return admin;
  }

  private async findTripOrFail(tripId: string): Promise<Trip> {
    const trip = await this.tripRepository.findOne({ where: { id: tripId } });
    if (!trip) {
      throw new NotFoundException("Trajet introuvable.");
    }
    return trip;
  }

  private async findBookingOrFail(bookingId: string): Promise<Booking> {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['passenger', 'trip', 'trip.driver', 'paymentTransaction'],
    });
    if (!booking) {
      throw new NotFoundException("Réservation introuvable.");
    }
    return booking;
  }

  private async findTripRequestOrFail(tripRequestId: string): Promise<TripRequest> {
    const tripRequest = await this.tripRequestRepository.findOne({
      where: { id: tripRequestId },
    });
    if (!tripRequest) {
      throw new NotFoundException("Demande de trajet introuvable.");
    }
    return tripRequest;
  }

  private async findManagedAdminAccount(actorId: string, userId: string) {
    await this.ensureSuperAdmin(
      actorId,
      'Only super admins can manage back-office accounts',
    );

    if (actorId === userId) {
      throw new BadRequestException(
        'Un super administrateur ne peut pas modifier son propre compte ici',
      );
    }

    const account = await this.userRepository.findOne({ where: { id: userId } });
    if (!account || !isBackOfficeRole(account.role)) {
      throw new NotFoundException('Compte administrateur introuvable.');
    }
    if (isSuperAdminRole(account.role)) {
      throw new ForbiddenException(
        'Un compte super administrateur ne peut pas être modifié depuis cette liste',
      );
    }

    return account;
  }

  private createUsersListQuery(
    roleFilter?: AdminUserSegment,
    registered?: { from?: Date; to?: Date },
    search?: string,
    vehicleType?: VehicleType,
    status?: UserStatus,
  ) {
    const query = roleFilter
      ? applyAdminUserSegmentFilter(
          this.userRepository.createQueryBuilder('user'),
          roleFilter,
        )
      : this.userRepository.createQueryBuilder('user');

    if (status) {
      query.andWhere('user.status = :adminUserStatus', { adminUserStatus: status });
    }

    if (vehicleType) {
      // EXISTS filters before pagination/counting, without duplicating owners
      // who have several active vehicles. TypeORM binds both parameters.
      const vehicleQuery = query
        .subQuery()
        .select('1')
        .from(Vehicle, 'activeVehicle')
        .where('activeVehicle.ownerId = user.id')
        .andWhere('activeVehicle.isActive = :adminVehicleActive', {
          adminVehicleActive: true,
        })
        .andWhere('activeVehicle.type = :adminVehicleType', {
          adminVehicleType: vehicleType,
        });
      query.andWhere(`EXISTS ${vehicleQuery.getQuery()}`);
    }

    if (registered?.from) {
      query.andWhere('user.createdAt >= :registeredFrom', {
        registeredFrom: registered.from,
      });
    }
    if (registered?.to) {
      query.andWhere('user.createdAt < :registeredTo', {
        registeredTo: registered.to,
      });
    }

    const term = normalizeUserSearch(search);
    if (term) {
      query.andWhere(USER_SEARCH_SQL, { userSearch: userSearchLikePattern(term) });
    }

    return query;
  }

  private applyUsersListOrder(query: SelectQueryBuilder<User>, sort: AdminUserSort) {
    const [primary, ...secondary] = adminUserSortExpressions(sort);
    query.orderBy(primary, sort.sortOrder, 'NULLS LAST');
    for (const expression of secondary) {
      query.addOrderBy(expression, sort.sortOrder, 'NULLS LAST');
    }
    // Stable pages when several users share a date or a name.
    return query.addOrderBy('user.id', sort.sortOrder);
  }

  private createKycListQuery(status?: KycStatus, search?: string) {
    const query = this.kycDocumentRepository
      .createQueryBuilder('kyc')
      .leftJoinAndSelect('kyc.user', 'user');

    if (status) {
      query.andWhere('kyc.status = :status', { status });
    }

    const term = search?.trim().slice(0, 160);
    if (term) {
      query.andWhere(
        `(
          user.firstName ILIKE :kycSearch
          OR user.lastName ILIKE :kycSearch
          OR user.phone ILIKE :kycSearch
          OR user.email ILIKE :kycSearch
        )`,
        { kycSearch: `%${term}%` },
      );
    }

    return query;
  }

  private createWalletAccountsQuery(search?: string) {
    const query = this.walletAccountRepository
      .createQueryBuilder('account')
      .leftJoinAndMapOne(
        'account.user',
        User,
        'walletUser',
        'walletUser.id = account.userId',
      )
      .addSelect(this.adminUserSelect('walletUser'))
      .where('account.type = :accountType', {
        accountType: WalletAccountType.POINTS,
      });
    this.applyWalletUserSearch(query, search, 'account', 'walletUser');
    return query;
  }

  private createWalletLedgerQuery(search?: string, requestedType?: string) {
    const entryType = this.normalizeWalletEntryType(requestedType);
    const query = this.walletLedgerRepository
      .createQueryBuilder('entry')
      .leftJoinAndMapOne(
        'entry.user',
        User,
        'walletUser',
        'walletUser.id = entry.userId',
      )
      .addSelect(this.adminUserSelect('walletUser'))
      .where('entry.accountType = :accountType', {
        accountType: WalletAccountType.POINTS,
      });

    if (entryType) {
      query.andWhere('entry.type = :entryType', { entryType });
    }
    this.applyWalletUserSearch(query, search, 'entry', 'walletUser');
    return query;
  }

  private createPaymentsQuery(
    status?: string,
    purpose?: string,
    search?: string,
  ) {
    const query = this.paymentRepository
      .createQueryBuilder('payment')
      .leftJoinAndMapOne(
        'payment.user',
        User,
        'paymentUser',
        'paymentUser.id = payment.userId',
      )
      .addSelect(this.adminUserSelect('paymentUser'));

    const statusFilter = this.normalizePaymentStatus(status);
    if (statusFilter) {
      query.andWhere('payment.status = :status', { status: statusFilter });
    }

    const purposeFilter = this.normalizePaymentPurpose(purpose);
    if (purposeFilter) {
      query.andWhere('payment.purpose = :purpose', { purpose: purposeFilter });
    }

    const term = search?.trim().slice(0, 160);
    if (term) {
      query.andWhere(
        `(
          payment.reference ILIKE :paymentSearch
          OR payment.orderNumber ILIKE :paymentSearch
          OR payment.providerReference ILIKE :paymentSearch
          OR payment.phone ILIKE :paymentSearch
          OR payment.description ILIKE :paymentSearch
          OR paymentUser.firstName ILIKE :paymentSearch
          OR paymentUser.lastName ILIKE :paymentSearch
          OR paymentUser.phone ILIKE :paymentSearch
          OR paymentUser.email ILIKE :paymentSearch
        )`,
        { paymentSearch: `%${term}%` },
      );
    }

    return query;
  }

  private async summarizePayments(
    status?: string,
    purpose?: string,
    search?: string,
    options: AdminListOptions = {},
  ) {
    const rows = await applyAdminRange(this.createPaymentsQuery(status, purpose, search), 'payment.createdAt', options)
      .select('payment.status', 'status')
      .addSelect('payment.currency', 'currency')
      .addSelect('COUNT(payment.id)', 'count')
      .addSelect('COALESCE(SUM(payment.amount), 0)', 'volume')
      .groupBy('payment.status')
      .addGroupBy('payment.currency')
      .getRawMany<{
        status: string;
        currency: string;
        count: string;
        volume: string;
      }>();

    const volume = new Map<string, number>();
    let total = 0;
    let pending = 0;
    let succeeded = 0;
    let failed = 0;

    for (const row of rows) {
      const count = Number(row.count ?? 0);
      total += count;
      if (row.status === PaymentStatus.SUCCEEDED) {
        succeeded += count;
        volume.set(
          row.currency,
          (volume.get(row.currency) ?? 0) + Number(row.volume ?? 0),
        );
      } else if (
        row.status === PaymentStatus.PENDING ||
        row.status === PaymentStatus.INITIATED
      ) {
        pending += count;
      } else if (
        row.status === PaymentStatus.FAILED ||
        row.status === PaymentStatus.CANCELLED
      ) {
        failed += count;
      }
    }

    return {
      total,
      pending,
      succeeded,
      failed,
      succeededVolume: Array.from(volume, ([currency, amount]) => ({
        currency,
        amount,
      })),
    };
  }

  private adminUserSelect(alias: string): string[] {
    return [
      `${alias}.id`,
      `${alias}.firstName`,
      `${alias}.lastName`,
      `${alias}.phone`,
      `${alias}.email`,
      `${alias}.role`,
      `${alias}.status`,
      `${alias}.isDriver`,
      `${alias}.isActive`,
    ];
  }

  private serializeAdminPayment(payment: PaymentWithUser) {
    const sanitized = this.sanitizePayment(payment)!;
    return {
      ...sanitized,
      id: sanitized.id,
      user: this.sanitizeUser(payment.user),
    };
  }

  private sanitizeKycDocument(kycDocument: KycDocument) {
    return {
      ...kycDocument,
      user: this.sanitizeUser(kycDocument.user),
    };
  }

  private async serializeUsersWithDriverQualification(
    users: User[],
    vehicleType?: VehicleType,
  ) {
    const qualifications = await this.loadDriverQualifications(users, vehicleType);
    return users.map((user) => ({
      ...this.sanitizeUser(user)!,
      ...adminUserIdentity(user),
      ...qualifications.get(user.id),
    }));
  }

  private async loadDriverQualifications(
    users: Array<Pick<User, 'id' | 'role' | 'isDriver'>>,
    vehicleType?: VehicleType,
  ): Promise<Map<string, AdminDriverQualification>> {
    const qualifications = new Map<string, AdminDriverQualification>();
    const userIds = [
      ...new Set(users.map((user) => user.id).filter(Boolean)),
    ];

    for (const user of users) {
      qualifications.set(user.id, {
        ...resolveDriverQualification({
          role: user.role,
          isDriver: user.isDriver,
          hasApprovedKyc: false,
          hasActiveVehicle: false,
        }),
        activeVehicleType: null,
      });
    }

    if (userIds.length === 0) {
      return qualifications;
    }

    const [approvedKycs, activeVehicles] = await Promise.all([
      this.kycDocumentRepository.find({
        where: { userId: In(userIds), status: KycStatus.APPROVED },
        select: ['id', 'userId'],
      }),
      this.userRepository.manager.find(Vehicle, {
        where: { ownerId: In(userIds), isActive: true },
        select: ['id', 'ownerId', 'type'],
        order: { createdAt: 'DESC', id: 'DESC' },
      }),
    ]);

    const approvedKycUserIds = new Set(
      approvedKycs
        .map((document) => document.userId)
        .filter((userId): userId is string => Boolean(userId)),
    );
    const activeVehicleOwnerIds = new Set(
      activeVehicles.map((vehicle) => vehicle.ownerId),
    );
    const activeVehicleTypes = new Map<string, VehicleType>();
    for (const vehicle of activeVehicles) {
      // Prefer a matching active type when filtering, so the front's defensive
      // filter agrees with the server even for owners of several vehicle types.
      // Otherwise the first vehicle is the latest created (UUID breaks ties).
      if (
        !activeVehicleTypes.has(vehicle.ownerId) ||
        vehicle.type === vehicleType
      ) {
        activeVehicleTypes.set(vehicle.ownerId, vehicle.type);
      }
    }

    for (const user of users) {
      qualifications.set(user.id, {
        ...resolveDriverQualification({
          role: user.role,
          isDriver: user.isDriver,
          hasApprovedKyc: approvedKycUserIds.has(user.id),
          hasActiveVehicle: activeVehicleOwnerIds.has(user.id),
        }),
        activeVehicleType: activeVehicleTypes.get(user.id) ?? null,
      });
    }

    return qualifications;
  }

  private normalizePagination(page: number, limit: number) {
    const pageNumber = Math.max(Number(page) || 1, 1);
    const requestedLimit = Math.max(Number(limit) || 10, 1);
    return {
      pageNumber,
      pageSize: Math.min(requestedLimit, this.maxPageLimit),
    };
  }

  private applyWalletUserSearch<T extends object>(
    query: SelectQueryBuilder<T>,
    search: string | undefined,
    rootAlias: 'account' | 'entry',
    userAlias: 'walletUser',
  ): void {
    const normalizedSearch = search?.trim();
    if (!normalizedSearch) {
      return;
    }

    query.andWhere(
      `(
        CAST(${rootAlias}.userId AS TEXT) ILIKE :walletSearch
        OR ${userAlias}.firstName ILIKE :walletSearch
        OR ${userAlias}.lastName ILIKE :walletSearch
        OR ${userAlias}.phone ILIKE :walletSearch
        OR ${userAlias}.email ILIKE :walletSearch
      )`,
      { walletSearch: `%${normalizedSearch.slice(0, 160)}%` },
    );
  }

  private normalizeWalletEntryType(
    requestedType?: string,
  ): WalletLedgerEntryType | undefined {
    if (!requestedType || requestedType === 'all') {
      return undefined;
    }
    if (
      !Object.values(WalletLedgerEntryType).includes(
        requestedType as WalletLedgerEntryType,
      )
    ) {
      throw new BadRequestException("Type d'écriture de portefeuille invalide");
    }
    return requestedType as WalletLedgerEntryType;
  }

  private serializeWalletAccount(account: WalletAccountWithUser) {
    return {
      id: account.id,
      userId: account.userId,
      type: account.type,
      balance: Number(account.balance),
      withdrawableBalance: Number(account.withdrawableBalance ?? 0),
      reservedWithdrawalBalance: Number(account.reservedWithdrawalBalance ?? 0),
      withdrawalsBlocked: Boolean(account.withdrawalsBlocked),
      currency: account.currency,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      user: this.sanitizeUser(account.user),
    };
  }

  private serializeWalletLedgerEntry(entry: WalletLedgerEntryWithUser) {
    return {
      id: entry.id,
      accountId: entry.accountId,
      userId: entry.userId,
      accountType: entry.accountType,
      type: entry.type,
      amount: Number(entry.amount),
      balanceAfter: Number(entry.balanceAfter),
      currency: entry.currency,
      relatedEntityType: entry.relatedEntityType,
      relatedEntityId: entry.relatedEntityId,
      paymentTransactionId: entry.paymentTransactionId,
      description: entry.description,
      createdAt: entry.createdAt,
      user: this.sanitizeUser(entry.user),
    };
  }

  private normalizeBookingStatus(status?: BookingStatus | string) {
    if (!status || status === 'all') {
      return undefined;
    }
    return Object.values(BookingStatus).includes(status as BookingStatus)
      ? (status as BookingStatus)
      : undefined;
  }

  private normalizeTripRequestStatus(status?: string) {
    if (!status || status === 'all') {
      return undefined;
    }
    return Object.values(TripRequestStatus).includes(status as TripRequestStatus)
      ? (status as TripRequestStatus)
      : undefined;
  }

  private normalizePaymentStatus(status?: string) {
    if (!status || status === 'all') {
      return undefined;
    }
    return Object.values(PaymentStatus).includes(status as PaymentStatus)
      ? (status as PaymentStatus)
      : undefined;
  }

  private normalizePaymentPurpose(purpose?: string) {
    if (!purpose || purpose === 'all') {
      return undefined;
    }
    return Object.values(PaymentPurpose).includes(purpose as PaymentPurpose)
      ? purpose
      : purpose.trim() || undefined;
  }

  private sanitizeUser(user?: User | null) {
    if (!user) {
      return null;
    }

    const {
      password: _password,
      accessToken: _accessToken,
      refreshToken: _refreshToken,
      googleId: _googleId,
      appleId: _appleId,
      fcmToken: _fcmToken,
      vehicles: _vehicles,
      trips: _trips,
      bookings: _bookings,
      receivedRatings: _receivedRatings,
      givenRatings: _givenRatings,
      sentMessages: _sentMessages,
      conversationParticipants: _conversationParticipants,
      subscriptions: _subscriptions,
      kycDocuments: _kycDocuments,
      favoriteLocations: _favoriteLocations,
      ...safeUser
    } = user;

    return safeUser;
  }

  private serializeAdminAccount(user: User) {
    return {
      id: user.id,
      phone: user.phone,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      status: user.status,
      isActive: user.isActive,
      isPhoneVerified: user.isPhoneVerified,
      passwordChangeRequired: user.passwordChangeRequired,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }

  private sanitizeTrip(trip?: Trip | null, includeBookings = false) {
    if (!trip) {
      return null;
    }

    const {
      driver,
      bookings,
      departurePoint,
      arrivalPoint,
      currentLocation,
      vehicle,
      ...rest
    } = trip;

    return {
      ...rest,
      pricePerSeat: Number(trip.pricePerSeat ?? 0),
      departureCoordinates: this.pointToCoordinates(departurePoint),
      arrivalCoordinates: this.pointToCoordinates(arrivalPoint),
      currentLocation: this.pointToCoordinates(currentLocation),
      driver: this.sanitizeUser(driver),
      vehicle: vehicle ?? null,
      bookings: includeBookings
        ? bookings?.map((booking) => this.sanitizeBooking(booking, false)) ?? []
        : undefined,
    };
  }

  private sanitizeBooking(booking: Booking, includeTrip = true) {
    const {
      passenger,
      trip,
      messages: _messages,
      paymentTransaction,
      passengerOriginPoint,
      passengerDestinationPoint,
      passengerCurrentLocation,
      ...rest
    } = booking;

    return {
      ...rest,
      paymentAmount:
        booking.paymentAmount === null ? null : Number(booking.paymentAmount),
      passengerOriginCoordinates: this.pointToCoordinates(passengerOriginPoint),
      passengerDestinationCoordinates: this.pointToCoordinates(
        passengerDestinationPoint,
      ),
      passengerCurrentLocation: this.pointToCoordinates(passengerCurrentLocation),
      passenger: this.sanitizeUser(passenger),
      trip: includeTrip ? this.sanitizeTrip(trip) : undefined,
      paymentTransaction: this.sanitizePayment(paymentTransaction),
    };
  }

  private sanitizePayment(payment?: PaymentTransaction | null) {
    if (!payment) {
      return null;
    }

    const {
      rawInitiationResponse: _rawInitiationResponse,
      rawCallbackPayload: _rawCallbackPayload,
      rawCheckResponse: _rawCheckResponse,
      ...safePayment
    } = payment;

    return {
      ...safePayment,
      amount: Number(payment.amount ?? 0),
    };
  }

  private pointToCoordinates(point?: Point | null): Coordinates {
    if (!point?.coordinates || point.coordinates.length < 2) {
      return null;
    }

    return [Number(point.coordinates[0]), Number(point.coordinates[1])];
  }
}
