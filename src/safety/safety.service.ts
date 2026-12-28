import { Injectable, Logger, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan, Between } from 'typeorm';
import { safetyAlertContext } from './safety-alert-context';
import { ConfigService } from '@nestjs/config';
import { recentSos, alertAdmins } from './safety-admin-alert';
import { createPhoneShutdownAlert } from './phone-shutdown-alert';
import { EmergencyContact } from './entities/emergency-contact.entity';
import { SafetyAlert, SafetyAlertType, SafetyAlertStatus } from './entities/safety-alert.entity';
import { UserReport, ReportReason, ReportStatus } from './entities/user-report.entity';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { isAdminRole } from '../users/user-role.policy';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { CreateEmergencyContactDto, UpdateEmergencyContactDto } from './dto/emergency-contact.dto';
import { CreateSafetyAlertDto, UpdateSafetyAlertStatusDto, UpdateLocationDto } from './dto/safety-alert.dto';
import { AdminDateRangeDto, adminRange, applyAdminList } from '../common/pagination/admin-query';
import {
  CreateUserReportDto,
  ListAdminUserReportsQueryDto,
  UpdateReportStatusDto,
} from './dto/user-report.dto';
import { NotificationService } from '../notifications/notifications.service';
import { Cron, CronExpression } from '@nestjs/schedule';

export interface SanitizedEmergencyContact {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  relationship: string | null;
  isActive: boolean;
  createdAt: Date;
}

export interface SanitizedSafetyAlert {
  contactDelivery: 'not_sent';
  id: string;
  userId: string;
  tripId: string | null;
  bookingId: string | null;
  type: SafetyAlertType;
  status: SafetyAlertStatus;
  message: string | null;
  latitude: number | null;
  longitude: number | null;
  batteryLevel: number | null;
  lastLocationUpdate: Date | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface SanitizedUserReport {
  id: string;
  reporterId: string;
  reportedUserId: string;
  reason: ReportReason;
  description: string;
  status: ReportStatus;
  tripId: string | null;
  bookingId: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
}

/**
 * Le back-office doit nommer les personnes concernees: la version utilisateur
 * d'un signalement ne transporte que des identifiants.
 */
export interface AdminUserReportParty {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  role: UserRole;
  status: UserStatus;
}

export interface AdminUserReport extends SanitizedUserReport {
  reporter: AdminUserReportParty | null;
  reportedUser: AdminUserReportParty | null;
  tripRoute: string | null;
  adminNotes: string | null;
  reviewedBy: string | null;
  updatedAt: Date;
}

export interface AdminUserReportsPage {
  reports: AdminUserReport[];
  total: number;
  page: number;
  limit: number;
}

@Injectable()
export class SafetyService {
  private readonly logger = new Logger(SafetyService.name);
  private readonly LOCATION_UPDATE_TIMEOUT = 5 * 60 * 1000; // 5 minutes en millisecondes
  private readonly LOW_BATTERY_THRESHOLD = 15; // 15% de batterie

  constructor(
    @InjectRepository(EmergencyContact)
    private readonly emergencyContactRepository: Repository<EmergencyContact>,
    @InjectRepository(SafetyAlert)
    private readonly safetyAlertRepository: Repository<SafetyAlert>,
    @InjectRepository(UserReport)
    private readonly userReportRepository: Repository<UserReport>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(Trip)
    private readonly tripRepository: Repository<Trip>,
    @InjectRepository(Booking)
    private readonly bookingRepository: Repository<Booking>,
    private readonly notificationService: NotificationService,
    private readonly config: ConfigService,
  ) {}

  // ==================== Emergency Contacts ====================

  async createEmergencyContact(
    userId: string,
    createDto: CreateEmergencyContactDto,
  ): Promise<SanitizedEmergencyContact> {
    this.logger.debug(`Creating emergency contact for user ${userId}`);

    // Vérifier le nombre de contacts existants (actifs ou non)
    const existingContactsCount = await this.emergencyContactRepository.count({
      where: { userId },
    });

    const MAX_EMERGENCY_CONTACTS = 5;
    if (existingContactsCount >= MAX_EMERGENCY_CONTACTS) {
      throw new BadRequestException(
        `Vous ne pouvez pas avoir plus de ${MAX_EMERGENCY_CONTACTS} contacts d'urgence. Veuillez supprimer un contact existant avant d'en ajouter un nouveau.`
      );
    }

    const contact = this.emergencyContactRepository.create({
      ...createDto,
      userId,
    });

    const saved = await this.emergencyContactRepository.save(contact);
    return this.sanitizeEmergencyContact(saved);
  }

  async createMultipleEmergencyContacts(
    userId: string,
    createDtos: CreateEmergencyContactDto[],
  ): Promise<SanitizedEmergencyContact[]> {
    this.logger.debug(`Creating ${createDtos.length} emergency contacts for user ${userId}`);

    const MAX_EMERGENCY_CONTACTS = 5;
    
    // Vérifier le nombre de contacts existants
    const existingContactsCount = await this.emergencyContactRepository.count({
      where: { userId },
    });

    // Vérifier que le total ne dépasse pas la limite
    const totalAfterCreation = existingContactsCount + createDtos.length;
    if (totalAfterCreation > MAX_EMERGENCY_CONTACTS) {
      const remainingSlots = MAX_EMERGENCY_CONTACTS - existingContactsCount;
      throw new BadRequestException(
        `Vous ne pouvez pas ajouter ${createDtos.length} contacts. Vous avez déjà ${existingContactsCount} contact(s) et pouvez en ajouter au maximum ${remainingSlots} de plus (limite totale : ${MAX_EMERGENCY_CONTACTS}).`
      );
    }

    // Vérifier qu'il n'y a pas de doublons dans la liste fournie
    const phones = createDtos.map(dto => dto.phone);
    const uniquePhones = new Set(phones);
    if (uniquePhones.size !== phones.length) {
      throw new BadRequestException(
        'Vous ne pouvez pas ajouter plusieurs contacts avec le même numéro de téléphone.'
      );
    }

    // Vérifier qu'aucun numéro n'existe déjà dans la base de données
    const existingContacts = await this.emergencyContactRepository.find({
      where: { userId },
    });
    const existingPhones = new Set(existingContacts.map(c => c.phone));
    const duplicatePhones = phones.filter(phone => existingPhones.has(phone));
    if (duplicatePhones.length > 0) {
      throw new BadRequestException(
        `Les numéros suivants existent déjà parmi vos contacts : ${duplicatePhones.join(', ')}`
      );
    }

    // Créer tous les contacts
    const contacts = createDtos.map(dto =>
      this.emergencyContactRepository.create({
        ...dto,
        userId,
      })
    );

    const saved = await this.emergencyContactRepository.save(contacts);
    return saved.map((contact) => this.sanitizeEmergencyContact(contact));
  }

  async findAllEmergencyContacts(userId: string): Promise<SanitizedEmergencyContact[]> {
    this.logger.debug(`Fetching emergency contacts for user ${userId}`);

    const contacts = await this.emergencyContactRepository.find({
      where: { userId },
      order: { createdAt: 'ASC' },
    });

    return contacts.map((contact) => this.sanitizeEmergencyContact(contact));
  }

  async updateEmergencyContact(
    userId: string,
    contactId: string,
    updateDto: UpdateEmergencyContactDto,
  ): Promise<SanitizedEmergencyContact> {
    this.logger.debug(`Updating emergency contact ${contactId} for user ${userId}`);

    const contact = await this.emergencyContactRepository.findOne({
      where: { id: contactId, userId },
    });

    if (!contact) {
      throw new NotFoundException('Contact d\'urgence non trouvé');
    }

    Object.assign(contact, updateDto);
    const updated = await this.emergencyContactRepository.save(contact);
    return this.sanitizeEmergencyContact(updated);
  }

  async deleteEmergencyContact(userId: string, contactId: string): Promise<void> {
    this.logger.debug(`Deleting emergency contact ${contactId} for user ${userId}`);

    const result = await this.emergencyContactRepository.delete({
      id: contactId,
      userId,
    });

    if (result.affected === 0) {
      throw new NotFoundException('Contact d\'urgence non trouvé');
    }
  }

  // ==================== Safety Alerts ====================

  async createSafetyAlert(userId: string, createDto: CreateSafetyAlertDto): Promise<SanitizedSafetyAlert> {
    if (![SafetyAlertType.EMERGENCY, SafetyAlertType.MANUAL_ALERT].includes(createDto.type)) {
      throw new BadRequestException("Ce type d’alerte est réservé au système.");
    }
    return this.recordAlert(userId, createDto);
  }

  private async recordAlert(userId: string, input: CreateSafetyAlertDto): Promise<SanitizedSafetyAlert> {
    const sos = input.type === SafetyAlertType.EMERGENCY || input.type === SafetyAlertType.MANUAL_ALERT;
    const { saved, created } = await this.safetyAlertRepository.manager.transaction(async manager => {
      if (sos) {
        const recent = await recentSos(manager, userId);
        if (recent) return { saved: recent, created: false };
      }
      const context = await safetyAlertContext(manager, userId, input);
      const alert = manager.create(SafetyAlert, {
        ...context,
        userId,
        type: input.type,
        status: SafetyAlertStatus.ACTIVE,
        message: input.message,
        latitude: input.latitude,
        longitude: input.longitude,
        batteryLevel: input.batteryLevel,
        lastLocationUpdate: input.latitude != null && input.longitude != null ? new Date() : null,
      });
      const saved = await manager.save(SafetyAlert, alert);
      if (sos) {
        await alertAdmins(manager, saved, this.config.get('SAFETY_ADMIN_SMS_ENABLED') === 'true');
      }
      return { saved, created: true };
    });
    if (created) await this.notifyAlertOwner(saved);
    return this.sanitizeSafetyAlert(saved);
  }

  async updateLocation(userId: string, updateDto: UpdateLocationDto): Promise<void> {
    this.logger.debug(`Updating location for user ${userId}`);

    // Vérifier s'il y a une alerte active pour cet utilisateur
    const activeAlert = await this.safetyAlertRepository.findOne({
      where: {
        userId,
        status: SafetyAlertStatus.ACTIVE,
      },
      order: { createdAt: 'DESC' },
    });

    if (activeAlert) {
      // Mettre à jour la dernière mise à jour de position
      activeAlert.latitude = updateDto.latitude;
      activeAlert.longitude = updateDto.longitude;
      activeAlert.batteryLevel = updateDto.batteryLevel ?? activeAlert.batteryLevel;
      activeAlert.lastLocationUpdate = new Date();
      await this.safetyAlertRepository.save(activeAlert);
    }

    // Vérifier le niveau de batterie
    if (updateDto.batteryLevel != null && updateDto.batteryLevel <= this.LOW_BATTERY_THRESHOLD) {
      // Vérifier s'il n'y a pas déjà une alerte de batterie faible active
      const existingBatteryAlert = await this.safetyAlertRepository.findOne({
        where: {
          userId,
          type: SafetyAlertType.LOW_BATTERY,
          status: SafetyAlertStatus.ACTIVE,
        },
      });

      if (!existingBatteryAlert) {
        await this.recordAlert(userId, {
          type: SafetyAlertType.LOW_BATTERY,
          latitude: updateDto.latitude,
          longitude: updateDto.longitude,
          batteryLevel: updateDto.batteryLevel,
          tripId: updateDto.tripId,
          bookingId: updateDto.bookingId,
        });
      }
    }
  }

  async findAllSafetyAlerts(userId: string): Promise<SanitizedSafetyAlert[]> {
    if (!userId) throw new ForbiddenException();
    const where = { userId };
    const alerts = await this.safetyAlertRepository.find({
      where,
      order: { createdAt: 'DESC' },
    });

    return alerts.map((alert) => this.sanitizeSafetyAlert(alert));
  }

  async findOneSafetyAlert(alertId: string, userId: string): Promise<SanitizedSafetyAlert> {
    if (!userId) throw new ForbiddenException();

    const alert = await this.safetyAlertRepository.findOne({
      where: { id: alertId, userId },
    });

    if (!alert) {
      throw new NotFoundException('Alerte de sécurité non trouvée');
    }


    return this.sanitizeSafetyAlert(alert);
  }

  async updateSafetyAlertStatus(
    alertId: string,
    userId: string,
    updateDto: UpdateSafetyAlertStatusDto,
  ): Promise<SanitizedSafetyAlert> {
    if (!userId) throw new ForbiddenException();

    const alert = await this.safetyAlertRepository.findOne({
      where: { id: alertId, userId },
    });

    if (!alert) {
      throw new NotFoundException('Alerte de sécurité non trouvée');
    }

    alert.status =
      updateDto.status === 'resolved' ? SafetyAlertStatus.RESOLVED : SafetyAlertStatus.FALSE_ALARM;
    alert.resolvedAt = new Date();
    alert.resolvedBy = userId;

    const updated = await this.safetyAlertRepository.save(alert);
    return this.sanitizeSafetyAlert(updated);
  }

  // Await work so local ticks cannot overlap; the transaction coordinates replicas.
  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async checkForPhoneShutdowns() {
    const now = new Date();
    let afterId: string | undefined;
    for (;;) {
      const batch = await this.safetyAlertRepository.find({
        where: {
          status: SafetyAlertStatus.ACTIVE,
          lastLocationUpdate: Between(new Date(now.getTime() - 24 * 60 * 60_000),
            new Date(now.getTime() - this.LOCATION_UPDATE_TIMEOUT)),
          ...(afterId ? { id: MoreThan(afterId) } : {}),
        },
        order: { id: 'ASC' }, take: 100,
      });
      for (const candidate of batch) {
        try {
          await createPhoneShutdownAlert(this.safetyAlertRepository, candidate, now, this.LOCATION_UPDATE_TIMEOUT);
        } catch (error) {
          this.logger.error('Unable to process phone shutdown candidate', error instanceof Error ? error.stack : undefined);
        }
      }
      if (batch.length < 100) break;
      afterId = batch[batch.length - 1].id;
    }
  }

  private isTripInProgress(trip: Trip): boolean {
    const now = new Date();
    return trip.status === TripStatus.ACTIVE && trip.departureDate <= now && !trip.completedAt;
  }

  // ==================== User Reports ====================

  async createUserReport(userId: string, createDto: CreateUserReportDto): Promise<SanitizedUserReport> {
    this.logger.debug(`Creating user report from ${userId} against ${createDto.reportedUserId}`);

    // Vérifier que l'utilisateur ne se signale pas lui-même
    if (userId === createDto.reportedUserId) {
      throw new BadRequestException('Vous ne pouvez pas vous signaler vous-même');
    }

    // Vérifier que l'utilisateur signalé existe
    const reportedUser = await this.userRepository.findOne({
      where: { id: createDto.reportedUserId },
    });

    if (!reportedUser) {
      throw new NotFoundException('Utilisateur signalé non trouvé');
    }

    let resolvedTripId: string | null = createDto.tripId ?? null;
    let resolvedBookingId: string | null = createDto.bookingId ?? null;

    // Validation stricte pour les signalements liés à un trajet/booking.
    if (createDto.bookingId) {
      const booking = await this.bookingRepository.findOne({
        where: { id: createDto.bookingId },
        relations: ['trip'],
      });

      if (!booking) {
        throw new NotFoundException("Réservation introuvable.");
      }

      if (!booking.trip) {
        throw new BadRequestException("Aucun trajet n’est associé à cette réservation.");
      }

      if (createDto.tripId && createDto.tripId !== booking.tripId) {
        throw new BadRequestException("Le trajet indiqué ne correspond pas à cette réservation.");
      }

      const isDriver = booking.trip.driverId === userId;
      const isPassenger = booking.passengerId === userId;

      if (!isDriver && !isPassenger) {
        throw new ForbiddenException(
          'Vous ne pouvez signaler un comportement que pour une réservation à laquelle vous participez',
        );
      }

      const expectedReportedUserId = isDriver ? booking.passengerId : booking.trip.driverId;
      if (createDto.reportedUserId !== expectedReportedUserId) {
        throw new BadRequestException(
          'Vous ne pouvez signaler que l autre participant de cette réservation',
        );
      }

      if (!this.isTripInProgress(booking.trip) || booking.status !== BookingStatus.ACCEPTED) {
        throw new BadRequestException(
          'Le signalement de comportement pendant le trajet est disponible uniquement pour une course active',
        );
      }

      resolvedTripId = booking.tripId;
      resolvedBookingId = booking.id;
    } else if (createDto.tripId) {
      const trip = await this.tripRepository.findOne({
        where: { id: createDto.tripId },
        relations: ['bookings'],
      });

      if (!trip) {
        throw new NotFoundException("Trajet introuvable.");
      }

      if (!this.isTripInProgress(trip)) {
        throw new BadRequestException(
          'Le signalement de comportement pendant le trajet est disponible uniquement pour un trajet actif',
        );
      }

      const participantIds = new Set<string>([trip.driverId]);
      for (const booking of trip.bookings || []) {
        if (booking.status === BookingStatus.ACCEPTED) {
          participantIds.add(booking.passengerId);
        }
      }

      if (!participantIds.has(userId)) {
        throw new ForbiddenException('Vous ne participez pas à ce trajet');
      }

      if (!participantIds.has(createDto.reportedUserId)) {
        throw new BadRequestException(
          'L’utilisateur signalé ne participe pas à ce trajet actif',
        );
      }

      resolvedTripId = trip.id;
      resolvedBookingId = null;
    }

    const report = this.userReportRepository.create({
      ...createDto,
      tripId: resolvedTripId,
      bookingId: resolvedBookingId,
      reporterId: userId,
    });

    const saved = await this.userReportRepository.save(report);

    // TODO: Notifier les admins du signalement

    return this.sanitizeUserReport(saved);
  }

  async findAllUserReports(userId?: string): Promise<SanitizedUserReport[]> {
    this.logger.debug(`Fetching user reports${userId ? ` for user ${userId}` : ''}`);

    const where = userId ? { reporterId: userId } : {};
    const reports = await this.userReportRepository.find({
      where,
      relations: ['reporter', 'reportedUser', 'trip', 'booking'],
      order: { createdAt: 'DESC' },
    });

    return reports.map((report) => this.sanitizeUserReport(report));
  }

  /**
   * Liste destinee au back-office: tous les signalements, filtres et pagines,
   * avec l'identite des personnes concernees.
   */
  async listAdminUserReports(
    query: ListAdminUserReportsQueryDto = {},
  ): Promise<AdminUserReportsPage> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));

    const builder = this.userReportRepository
      .createQueryBuilder('report')
      .leftJoinAndSelect('report.reporter', 'reporter')
      .leftJoinAndSelect('report.reportedUser', 'reportedUser')
      .leftJoinAndSelect('report.trip', 'trip')
      .orderBy('report.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    applyAdminList(builder, 'report', query, ['createdAt', 'updatedAt', 'reviewedAt', 'status', 'reason']);

    if (query.status) {
      builder.andWhere('report.status = :status', { status: query.status });
    }

    if (query.reason) {
      builder.andWhere('report.reason = :reason', { reason: query.reason });
    }

    const search = query.search?.trim();
    if (search) {
      builder.andWhere(
        `(
          reporter."firstName" ILIKE :search
          OR reporter."lastName" ILIKE :search
          OR reporter.phone ILIKE :search
          OR "reportedUser"."firstName" ILIKE :search
          OR "reportedUser"."lastName" ILIKE :search
          OR "reportedUser".phone ILIKE :search
        )`,
        { search: `%${search}%` },
      );
    }

    const [reports, total] = await builder.getManyAndCount();

    return {
      reports: reports.map((report) => this.sanitizeAdminUserReport(report)),
      total,
      page,
      limit,
    };
  }

  async adminReportStats(input: AdminDateRangeDto) {
    const { from, to } = adminRange(input, true);
    const rows = await this.userReportRepository.createQueryBuilder('report')
      .select('report.reason', 'reason').addSelect('report.status', 'status').addSelect('COUNT(*)', 'count')
      .where('report.createdAt >= :from AND report.createdAt < :to', { from, to })
      .groupBy('report.reason').addGroupBy('report.status')
      .getRawMany<{ reason: string; status: string; count: string }>();
    const byReason = Object.fromEntries(Object.values(ReportReason).map(key => [key, 0]));
    const byStatus = Object.fromEntries(Object.values(ReportStatus).map(key => [key, 0]));
    let total = 0;
    for (const row of rows) {
      const count = Number(row.count);
      byReason[row.reason] = (byReason[row.reason] ?? 0) + count;
      byStatus[row.status] = (byStatus[row.status] ?? 0) + count;
      total += count;
    }
    return { total, byReason, byStatus, period: { from, to, timezone: 'UTC', dateField: 'createdAt', toExclusive: true } };
  }

  async findOneUserReport(reportId: string, userId?: string): Promise<SanitizedUserReport> {
    this.logger.debug(`Fetching user report ${reportId}`);

    const report = await this.userReportRepository.findOne({
      where: { id: reportId },
      relations: ['reporter', 'reportedUser', 'trip', 'booking'],
    });

    if (!report) {
      throw new NotFoundException('Signalement non trouvé');
    }

    // Vérifier les permissions (seul le reporter ou un admin peut voir le signalement)
    if (userId && report.reporterId !== userId) {
      throw new ForbiddenException('Vous n\'avez pas accès à ce signalement');
    }

    return this.sanitizeUserReport(report);
  }

  async updateReportStatus(
    reportId: string,
    adminId: string,
    updateDto: UpdateReportStatusDto,
  ): Promise<SanitizedUserReport> {
    this.logger.debug(`Updating user report ${reportId} status`);

    // Vérifier que l'utilisateur est un admin
    const admin = await this.userRepository.findOne({
      where: { id: adminId },
    });

    if (!admin || !isAdminRole(admin.role)) {
      throw new ForbiddenException('Seuls les administrateurs peuvent modifier le statut d\'un signalement');
    }

    const report = await this.userReportRepository.findOne({
      where: { id: reportId },
    });

    if (!report) {
      throw new NotFoundException('Signalement non trouvé');
    }

    report.status =
      updateDto.status === 'under_review'
        ? ReportStatus.UNDER_REVIEW
        : updateDto.status === 'resolved'
          ? ReportStatus.RESOLVED
          : ReportStatus.DISMISSED;
    report.reviewedAt = new Date();
    report.reviewedBy = adminId;
    report.adminNotes = updateDto.adminNotes || null;

    const updated = await this.userReportRepository.save(report);
    return this.sanitizeUserReport(updated);
  }

  // ==================== Helper Methods ====================

  private async notifyAlertOwner(alert: SafetyAlert): Promise<void> {
    // Contact numbers, free text and GPS never belong in logs or a lock-screen preview.
    try {
      const { userId } = alert;
      if (!await this.emergencyContactRepository.existsBy({ userId, isActive: true })) return;
      const user = await this.userRepository.findOne({ where: { id: userId }, select: { fcmToken: true } });
      if (!user?.fcmToken) return;
      await this.notificationService.sendNotification(
        user.fcmToken,
        'Alerte de sécurité',
        'Alerte enregistrée. Vos contacts personnels n’ont pas été prévenus.',
        { alertId: alert.id, type: alert.type },
        userId,
      );
    } catch {
      // Recording an alert must survive an unavailable notification provider.
      this.logger.warn('SAFETY_OWNER_NOTIFICATION_FAILED');
    }
  }

  private sanitizeEmergencyContact(contact: EmergencyContact): SanitizedEmergencyContact {
    return {
      id: contact.id,
      name: contact.name,
      phone: contact.phone,
      email: contact.email,
      relationship: contact.relationship,
      isActive: contact.isActive,
      createdAt: contact.createdAt,
    };
  }

  private sanitizeSafetyAlert(alert: SafetyAlert): SanitizedSafetyAlert {
    return {
      id: alert.id,
      contactDelivery: 'not_sent',
      userId: alert.userId,
      tripId: alert.tripId,
      bookingId: alert.bookingId,
      type: alert.type,
      status: alert.status,
      message: alert.message,
      latitude: alert.latitude != null ? Number(alert.latitude) : null,
      longitude: alert.longitude != null ? Number(alert.longitude) : null,
      batteryLevel: alert.batteryLevel != null ? Number(alert.batteryLevel) : null,
      lastLocationUpdate: alert.lastLocationUpdate,
      createdAt: alert.createdAt,
      resolvedAt: alert.resolvedAt,
    };
  }

  private sanitizeUserReport(report: UserReport): SanitizedUserReport {
    return {
      id: report.id,
      reporterId: report.reporterId,
      reportedUserId: report.reportedUserId,
      reason: report.reason,
      description: report.description,
      status: report.status,
      tripId: report.tripId,
      bookingId: report.bookingId,
      createdAt: report.createdAt,
      reviewedAt: report.reviewedAt,
    };
  }

  private sanitizeAdminUserReportParty(
    user: User | null | undefined,
  ): AdminUserReportParty | null {
    if (!user) {
      return null;
    }

    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      role: user.role,
      status: user.status,
    };
  }

  private sanitizeAdminUserReport(report: UserReport): AdminUserReport {
    const trip = report.trip;

    return {
      ...this.sanitizeUserReport(report),
      reporter: this.sanitizeAdminUserReportParty(report.reporter),
      reportedUser: this.sanitizeAdminUserReportParty(report.reportedUser),
      tripRoute: trip
        ? `${trip.departureLocation} → ${trip.arrivalLocation}`
        : null,
      adminNotes: report.adminNotes,
      reviewedBy: report.reviewedBy,
      updatedAt: report.updatedAt,
    };
  }
}

