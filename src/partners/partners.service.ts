import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, EntityManager } from 'typeorm';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { buildProfileState } from '../users/profile-state';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { SupportService } from '../support/support.service';
import { SupportTicketCategory, SupportTicketPriority } from '../support/entities/support-ticket.entity';
import { Notification, NotificationStatus } from '../notifications/entities/notification.entity';
import { ReferralsService } from '../referrals/referrals.service';
import { AddCompanyManagerDto, CreateCompanyOrganizationDto, CreateFieldAgentDto, CreateFieldLeadDto, CreateFieldOrganizationDto, CreateFieldTicketDto, CreatePartnerOrganizationDto, SetFieldTargetDto, SetFieldZonesDto } from './partners.dto';
import { PartnerFieldLead, PartnerFieldTarget, PartnerFieldTicket, PartnerMember, PartnerOrganization } from './partner.entities';
import { canonicalFieldPhone, fieldPhoneVariants } from './field-phone';
import { fieldSummaryAccumulator } from './field-summary';
import { FieldLeadPageQuery } from './partners.dto';
import { CacheService } from '../common/services/cache.service';
import { ProviderSingleFlight } from '../common/provider-work';

import { fieldCoverage, fieldZoneDrivers, FIELD_LOCATION_MAX_AGE_SECONDS } from './field-zones';

const FIELD_PERMISSIONS = ['organization.read', 'support.tickets', 'support.tickets.read', 'leads.create', 'recruits.read_own', 'targets.read_own', 'issues.create'];
const SUPERVISOR_PERMISSIONS = [...FIELD_PERMISSIONS, 'recruits.read_team', 'organization.members.read'];
const ADMIN_PERMISSIONS = SUPERVISOR_PERMISSIONS;
const COMPANY_PARTNER_TYPES = ['FLEET_OWNER', 'AFFILIATE'];
const COMPANY_MANAGER_ROLES = ['ORG_ADMIN', 'ORG_MANAGER'];

@Injectable()
export class PartnersService {
  private readonly fieldReads = new ProviderSingleFlight();
  constructor(
    @InjectRepository(PartnerOrganization) private readonly organizations: Repository<PartnerOrganization>,
    @InjectRepository(PartnerMember) private readonly members: Repository<PartnerMember>,
    @InjectRepository(PartnerFieldLead) private readonly leads: Repository<PartnerFieldLead>,
    @InjectRepository(PartnerFieldTarget) private readonly targets: Repository<PartnerFieldTarget>,
    @InjectRepository(PartnerFieldTicket) private readonly tickets: Repository<PartnerFieldTicket>,
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(Trip) private readonly trips: Repository<Trip>,
    private readonly support: SupportService,
    @Optional() private readonly referrals?: ReferralsService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  private async member(userId: string, organizationId: string): Promise<PartnerMember> {
    const member = await this.members.findOne({ where: { userId, organizationId, status: 'ACTIVE' }, relations: { organization: true } });
    if (!member) throw new ForbiddenException('Accès refusé');
    return member;
  }

  async fieldMember(userId: string, organizationId: string, write = false): Promise<PartnerMember> {
    const member = await this.member(userId, organizationId);
    if ((write ? member.organization.status !== 'ACTIVE' : !['ACTIVE', 'SUSPENDED', 'CLOSED'].includes(member.organization.status)) || !member.organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING' && type.status === 'ACTIVE') || !['ORG_ADMIN', 'FIELD_SUPERVISOR', 'FIELD_AGENT'].includes(member.role)) {
      throw new ForbiddenException('Accès terrain refusé');
    }
    return member;
  }

  private toMine(member: PartnerMember) {
    const organization = member.organization;
    return { id: organization.id, displayName: organization.displayName, legalType: organization.legalType, status: organization.status, membershipStatus: member.status, roles: [member.role], partnerTypes: organization.partnerTypes };
  }

  async listOrganizations(userId: string) {
    const members = await this.members.find({ where: { userId, status: 'ACTIVE' }, relations: { organization: true }, order: { createdAt: 'DESC' } });
    return { items: members.map((member) => this.toMine(member)) };
  }

  async createOrganization(userId: string, dto: CreatePartnerOrganizationDto) {
    if (new Set(dto.partnerTypes).size !== dto.partnerTypes.length) throw new BadRequestException('Catégories en double');
    if (dto.partnerTypes.includes('FIELD_MARKETING')) throw new ForbiddenException('Les espaces terrain sont créés par Zwanga');
    return this.organizations.manager.transaction(async (manager) => {
      const organization = await manager.save(manager.create(PartnerOrganization, {
        displayName: dto.displayName.trim(), legalName: dto.legalName?.trim() ?? null, legalType: dto.legalType,
        status: 'PROSPECT', partnerTypes: dto.partnerTypes.map((type) => ({ type, status: 'REQUESTED' })),
      }));
      const member = await manager.save(manager.create(PartnerMember, { organizationId: organization.id, userId, role: 'ORG_ADMIN', status: 'ACTIVE' }));
      const admins = await manager.getRepository(User).find({
        select: { id: true },
        where: { role: In([UserRole.ADMIN, UserRole.SUPER_ADMIN]), status: UserStatus.ACTIVE, isActive: true },
      });
      if (admins.length) {
        const notifications = manager.getRepository(Notification);
        await notifications.save(admins.map((admin) => notifications.create({
          userId: admin.id, fcmToken: '', title: 'Nouvel espace partenaire',
          body: `${organization.displayName} attend une validation.`,
          data: { type: 'partner_space_created', organizationId: organization.id },
          status: NotificationStatus.SENT, isRead: false, isActive: true,
        })));
      }
      member.organization = organization;
      return this.toMine(member);
    });
  }

  async capabilities(userId: string, organizationId: string) {
    const member = await this.member(userId, organizationId);
    const organization = member.organization;
    const activePartnerTypes = organization.partnerTypes.filter((type) => type.status === 'ACTIVE').map((type) => type.type);
    const fieldAvailable = activePartnerTypes.includes('FIELD_MARKETING');
    const fleetAvailable = activePartnerTypes.includes('FLEET_OWNER') && ['ACTIVE','SUSPENDED'].includes(organization.status) && ['ORG_ADMIN','ORG_MANAGER','FLEET_MANAGER','VIEWER','FINANCE_VIEWER'].includes(member.role);
    const fleetPermissions = !fleetAvailable ? [] : organization.status === 'ACTIVE' && ['ORG_ADMIN','ORG_MANAGER','FLEET_MANAGER'].includes(member.role) ? ['vehicles.read','vehicles.request','vehicles.assign_driver'] : ['vehicles.read'];
    const fleetApplicationsPermissions = fleetAvailable && ['ORG_ADMIN','ORG_MANAGER','FLEET_MANAGER'].includes(member.role)
      ? ['fleet.applications.read', ...(organization.status === 'ACTIVE' ? ['fleet.applications.review'] : [])] : [];
    const rolePermissions = member.role === 'ORG_ADMIN' ? ADMIN_PERMISSIONS : member.role === 'FIELD_SUPERVISOR' ? SUPERVISOR_PERMISSIONS : member.role === 'FIELD_AGENT' ? FIELD_PERMISSIONS : ['organization.read'];
    const permissions = !fieldAvailable ? ['organization.read'] : organization.status === 'ACTIVE' ? rolePermissions : ['SUSPENDED', 'CLOSED'].includes(organization.status) ? rolePermissions.filter((permission) => ['organization.read', 'support.tickets.read', 'recruits.read_own', 'recruits.read_team', 'targets.read_own', 'organization.members.read'].includes(permission)) : ['organization.read'];
    return {
      organizationId, organizationStatus: organization.status, roles: [member.role], activePartnerTypes,
      features: [...(fieldAvailable ? ['marketing.campaigns'] : []),...(fleetAvailable ? ['fleet.registry'] : [])], permissions: [...new Set([...permissions,...fleetPermissions,...fleetApplicationsPermissions,...(fleetAvailable && ['ORG_ADMIN','ORG_MANAGER','FLEET_MANAGER'].includes(member.role) ? ['fleet.payments.confirm'] : [])])],
    };
  }

  async activateOrganization(organizationId: string) {
    return this.organizations.manager.transaction(async (manager) => {
      const organization = await manager.getRepository(PartnerOrganization).findOne({
        where: { id: organizationId }, lock: { mode: 'pessimistic_write' },
      });
      if (!organization) throw new NotFoundException('Espace inconnu');
      if (organization.status !== 'PROSPECT' || organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING')) {
        throw new ConflictException('Seules les demandes partenaires en attente peuvent être validées');
      }
      organization.status = 'ACTIVE';
      organization.partnerTypes = organization.partnerTypes.map((type) => ({ ...type, status: 'ACTIVE' }));
      await manager.save(organization);
      return { id: organization.id, status: organization.status, partnerTypes: organization.partnerTypes };
    });
  }

  /** `fieldOnly` : le responsable marketing ne voit que les équipes terrain. */
  async listAdminOrganizations(requested?: string, fieldOnly = false) {
    if (requested && !['PARTNER', 'FIELD', 'COMPANY'].includes(requested)) throw new BadRequestException('Périmètre invalide');
    if (fieldOnly && requested && requested !== 'FIELD') throw new ForbiddenException('Seules les équipes terrain sont accessibles.');
    const scope = fieldOnly ? 'FIELD' : requested;
    const query = this.organizations.createQueryBuilder('organization');
    const fieldCategory = JSON.stringify([{ type: 'FIELD_MARKETING' }]);
    if (scope === 'FIELD') query.andWhere('organization.partnerTypes @> CAST(:fieldCategory AS jsonb)', { fieldCategory });
    if (scope === 'PARTNER' || scope === 'COMPANY') query.andWhere('NOT (organization.partnerTypes @> CAST(:fieldCategory AS jsonb))', { fieldCategory });
    if (scope === 'COMPANY') query.andWhere('organization.legalType = :legalType', { legalType: 'COMPANY' });
    const [organizations, total] = await query.orderBy('organization.createdAt', 'DESC').take(200).getManyAndCount();
    return { items: organizations.map((organization) => ({ id: organization.id, displayName: organization.displayName, legalName: organization.legalName, legalType: organization.legalType, status: organization.status, partnerTypes: organization.partnerTypes, createdAt: organization.createdAt })), total };
  }

  /** `fieldOnly` : équipe terrain seulement, sans les gestionnaires d'autres espaces. */
  async listAdminMembers(organizationId: string, requestedPeriod?: string, fieldOnly = false) {
    const known = fieldOnly
      ? (await this.organizations.findOne({ where: { id: organizationId } }))?.partnerTypes.some((type) => type.type === 'FIELD_MARKETING')
      : await this.organizations.exists({ where: { id: organizationId } });
    if (!known) throw new NotFoundException('Espace inconnu');
    if (requestedPeriod && !/^\d{4}-(0[1-9]|1[0-2])$/.test(requestedPeriod)) throw new BadRequestException('Mois invalide');
    const period = requestedPeriod ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa', year: 'numeric', month: '2-digit' }).format(new Date());
    const members = await this.members.find({ where: { organizationId, status: 'ACTIVE', ...(fieldOnly ? { role: In(['FIELD_AGENT', 'FIELD_SUPERVISOR']) } : {}) }, relations: { user: true }, order: { createdAt: 'ASC' } });
    const targets = members.length ? await this.targets.findBy({ organizationId, period, agentId: In(members.map((member) => member.userId)) }) : [];
    const targetByAgent = new Map(targets.map((target) => [target.agentId, target.goal]));
    return { items: members.map((member) => ({ userId: member.userId, name: [member.user?.firstName, member.user?.lastName].filter(Boolean).join(' '), phone: member.user?.phone ?? null, role: member.role, target: targetByAgent.get(member.userId) ?? null, zones: member.zones ?? [], coverage: member.coverage ?? null })) };
  }

  async createFieldOrganization(dto: CreateFieldOrganizationDto) {
    if (dto.displayName.trim().length < 2) throw new BadRequestException('Nom d’équipe trop court');
    const organization = await this.organizations.save(this.organizations.create({
      displayName: dto.displayName.trim(), legalName: null, legalType: 'COMPANY', status: 'ACTIVE',
      partnerTypes: [{ type: 'FIELD_MARKETING', status: 'ACTIVE' }],
    }));
    return { id: organization.id, displayName: organization.displayName, status: organization.status };
  }

  async createFieldAgent(organizationId: string, dto: CreateFieldAgentDto) {
    const existing = dto.accountMode === 'existing' || dto.userId !== undefined;
    if (existing) {
      if (!dto.userId || dto.accountMode === 'new' || [dto.phone, dto.firstName, dto.lastName, dto.initialPin].some(value => value !== undefined)) {
        throw new BadRequestException('Sélectionnez un utilisateur existant sans renseigner de nouveau compte');
      }
    } else if (!dto.firstName || !dto.lastName || dto.firstName.trim().length < 2 || dto.lastName.trim().length < 2) {
      throw new BadRequestException('Nom d’agent invalide');
    }
    if (!existing && !dto.phone) throw new BadRequestException('Le téléphone est requis pour un nouveau compte');
    if (dto.accountMode === 'new' && !dto.initialPin) throw new BadRequestException('Le code PIN initial est requis pour un nouveau compte');
    const organization = await this.organizations.findOneBy({ id: organizationId });
    if (!organization || organization.status !== 'ACTIVE' || !organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING' && type.status === 'ACTIVE')) throw new NotFoundException('Équipe terrain inconnue');
    const canonical = existing ? null : canonicalFieldPhone(dto.phone!);
    // Hash before acquiring database locks; an existing account never changes PIN.
    const password = !existing && dto.initialPin ? await bcrypt.hash(dto.initialPin, 10) : undefined;
    try {
      return await this.organizations.manager.transaction(async (manager) => {
        const userRepo = manager.getRepository(User);
        const memberRepo = manager.getRepository(PartnerMember);
        let user = await userRepo.findOne({
          where: existing ? { id: dto.userId } : { phone: In(fieldPhoneVariants(canonical!)) },
          select: ['id', 'phone', 'firstName', 'lastName', 'role', 'status', 'isActive', 'password'],
          lock: { mode: 'pessimistic_write' },
        });
        if (existing && !user) throw new NotFoundException('Utilisateur sélectionné introuvable');
        if (dto.accountMode === 'new' && user) throw new ConflictException('Ce numéro appartient déjà à un compte. Choisissez « Utilisateur existant ».');
        if (!user) {
          if (!dto.initialPin) throw new BadRequestException('Le code PIN initial est requis pour un nouveau compte');
          user = await userRepo.save(userRepo.create({
            phone: canonical!, firstName: dto.firstName!.trim(), lastName: dto.lastName!.trim(),
            password, role: UserRole.PASSENGER,
            status: UserStatus.ACTIVE, isActive: true, isDriver: false, isPhoneVerified: false,
          }));
        } else if (!user.isActive || [UserStatus.SUSPENDED, UserStatus.INACTIVE].includes(user.status) || [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER].includes(user.role)) {
          throw new ForbiddenException('Ce compte ne peut pas être agent terrain');
        } else if (!user.password) {
          throw new BadRequestException('Ce compte doit définir un PIN avant son affectation');
        } else if (!user.phone) {
          throw new BadRequestException('Ce compte doit renseigner un téléphone avant son affectation');
        }
        let member = await memberRepo.findOneBy({ organizationId, userId: user.id });
        if (member?.status === 'ACTIVE') throw new ConflictException('Agent déjà présent dans cette équipe');
        member ??= memberRepo.create({ organizationId, userId: user.id });
        member.role = dto.role ?? 'FIELD_AGENT';
        member.status = 'ACTIVE';
        await memberRepo.save(member);
        return { userId: user.id, name: [user.firstName, user.lastName].join(' '), phone: user.phone, role: member.role, status: member.status };
      });
    } catch (error) {
      // A concurrent creation is a conflict, never a partially created membership.
      if (error?.code === '23505' || error?.driverError?.code === '23505') {
        throw new ConflictException('Ce compte ou cette affectation existe déjà. Actualisez la liste des utilisateurs.');
      }
      throw error;
    }
  }

  async listFieldMembers(userId: string, organizationId: string) {
    const actor = await this.fieldMember(userId, organizationId);
    if (!['ORG_ADMIN', 'FIELD_SUPERVISOR'].includes(actor.role)) throw new ForbiddenException('Accès membres refusé');
    const members = await this.members.find({ where: { organizationId, status: 'ACTIVE' }, relations: { user: true }, order: { createdAt: 'ASC' } });
    return { items: members.map((member) => ({ userId: member.userId, name: [member.user?.firstName, member.user?.lastName].filter(Boolean).join(' '), phone: member.user?.phone ?? null, role: member.role, status: member.status })) };
  }

  async removeFieldAgent(organizationId: string, targetUserId: string) {
    const target = await this.members.findOneBy({ organizationId, userId: targetUserId, status: 'ACTIVE' });
    if (!target || !['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(target.role)) throw new NotFoundException('Agent terrain inconnu');
    target.status = 'REMOVED';
    await this.members.save(target);
    return { ok: true };
  }

  /** Entreprise créée par Zwanga : active d'emblée, sans membre ; ses responsables sont rattachés ensuite. */
  async createCompanyOrganization(dto: CreateCompanyOrganizationDto) {
    const displayName = dto.displayName.trim();
    if (displayName.length < 2) throw new BadRequestException('Nom d’entreprise trop court');
    if (!dto.partnerTypes.length || dto.partnerTypes.some((type) => !COMPANY_PARTNER_TYPES.includes(type))) throw new BadRequestException('Activité invalide : les équipes terrain sont créées séparément');
    if (new Set(dto.partnerTypes).size !== dto.partnerTypes.length) throw new BadRequestException('Catégories en double');
    const organization = await this.organizations.save(this.organizations.create({
      displayName, legalName: dto.legalName?.trim() || null, legalType: 'COMPANY', status: 'ACTIVE',
      partnerTypes: dto.partnerTypes.map((type) => ({ type, status: 'ACTIVE' })),
    }));
    return { id: organization.id, displayName: organization.displayName, legalName: organization.legalName, legalType: organization.legalType, status: organization.status, partnerTypes: organization.partnerTypes, createdAt: organization.createdAt };
  }

  /** Rattache un responsable (ORG_ADMIN) ou un gestionnaire (ORG_MANAGER) : compte existant inchangé, ou nouveau compte avec PIN initial. */
  async addCompanyManager(organizationId: string, dto: AddCompanyManagerDto) {
    if (!COMPANY_MANAGER_ROLES.includes(dto.role)) throw new BadRequestException('Rôle d’entreprise invalide');
    const existing = dto.accountMode === 'existing';
    if (existing) {
      if (!dto.userId || [dto.phone, dto.firstName, dto.lastName, dto.initialPin].some((value) => value !== undefined)) {
        throw new BadRequestException('Sélectionnez un utilisateur existant sans renseigner de nouveau compte');
      }
    } else if (dto.accountMode !== 'new' || dto.userId !== undefined || !dto.phone || !dto.initialPin || !dto.firstName?.trim() || !dto.lastName?.trim() || dto.firstName.trim().length < 2 || dto.lastName.trim().length < 2) {
      throw new BadRequestException('Nouveau compte incomplet : prénom, nom, téléphone et PIN initial sont requis');
    }
    const organization = await this.organizations.findOneBy({ id: organizationId });
    if (!organization || organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING')) throw new NotFoundException('Entreprise inconnue');
    if (organization.status === 'CLOSED') throw new ConflictException('Cette entreprise est fermée');
    const canonical = existing ? null : canonicalFieldPhone(dto.phone!);
    // Hash before acquiring database locks; an existing account never changes PIN.
    const password = existing ? undefined : await bcrypt.hash(dto.initialPin!, 10);
    try {
      return await this.organizations.manager.transaction(async (manager) => {
        const userRepo = manager.getRepository(User);
        const memberRepo = manager.getRepository(PartnerMember);
        let user = await userRepo.findOne({
          where: existing ? { id: dto.userId } : { phone: In(fieldPhoneVariants(canonical!)) },
          select: ['id', 'phone', 'firstName', 'lastName', 'role', 'status', 'isActive', 'password'],
          lock: { mode: 'pessimistic_write' },
        });
        if (existing && !user) throw new NotFoundException('Utilisateur sélectionné introuvable');
        if (!existing && user) throw new ConflictException('Ce numéro appartient déjà à un compte. Choisissez « Utilisateur existant ».');
        if (!user) {
          user = await userRepo.save(userRepo.create({
            phone: canonical!, firstName: dto.firstName!.trim(), lastName: dto.lastName!.trim(),
            password, role: UserRole.PASSENGER,
            status: UserStatus.ACTIVE, isActive: true, isDriver: false, isPhoneVerified: false,
          }));
        } else if (!user.isActive || [UserStatus.SUSPENDED, UserStatus.INACTIVE].includes(user.status) || [UserRole.ADMIN, UserRole.SUPER_ADMIN, UserRole.MARKETER, UserRole.MARKETING_MANAGER].includes(user.role)) {
          throw new ForbiddenException('Ce compte ne peut pas gérer un espace partenaire');
        } else if (!user.password) {
          throw new BadRequestException('Ce compte doit définir un PIN avant son rattachement');
        } else if (!user.phone) {
          throw new BadRequestException('Ce compte doit renseigner un téléphone avant son rattachement');
        }
        let member = await memberRepo.findOneBy({ organizationId, userId: user.id });
        if (member?.status === 'ACTIVE') throw new ConflictException('Cette personne est déjà rattachée à l’entreprise');
        member ??= memberRepo.create({ organizationId, userId: user.id });
        member.role = dto.role;
        member.status = 'ACTIVE';
        await memberRepo.save(member);
        return { userId: user.id, name: [user.firstName, user.lastName].join(' '), phone: user.phone, role: member.role, status: member.status };
      });
    } catch (error) {
      const failure = error as { code?: string; driverError?: { code?: string } } | undefined;
      // A concurrent creation is a conflict, never a partially created membership.
      if (failure?.code === '23505' || failure?.driverError?.code === '23505') {
        throw new ConflictException('Ce compte ou ce rattachement existe déjà. Actualisez la liste des utilisateurs.');
      }
      throw error;
    }
  }

  /** Retire un responsable ou un gestionnaire ; son compte Zwanga reste intact. */
  async removeCompanyManager(organizationId: string, targetUserId: string) {
    return this.organizations.manager.transaction(async (manager) => {
      // Lock the company so two concurrent removals cannot drop its last two responsables together.
      const organization = await manager.getRepository(PartnerOrganization).findOne({ where: { id: organizationId }, lock: { mode: 'pessimistic_write' } });
      if (!organization || organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING')) throw new NotFoundException('Entreprise inconnue');
      const memberRepo = manager.getRepository(PartnerMember);
      const target = await memberRepo.findOneBy({ organizationId, userId: targetUserId, status: 'ACTIVE' });
      if (!target || !COMPANY_MANAGER_ROLES.includes(target.role)) throw new NotFoundException('Responsable ou gestionnaire inconnu');
      if (target.role === 'ORG_ADMIN' && await memberRepo.countBy({ organizationId, role: 'ORG_ADMIN', status: 'ACTIVE' }) <= 1) {
        throw new ConflictException('Rattachez d’abord un autre responsable : une entreprise garde toujours au moins un responsable.');
      }
      target.status = 'REMOVED';
      await memberRepo.save(target);
      return { ok: true };
    });
  }

  private async leadProgress(leads: PartnerFieldLead[], manager?: EntityManager) {
    const phones = [...new Set(leads.flatMap((lead) => fieldPhoneVariants(lead.phone)))];
    // Avoid the KYC history x vehicles Cartesian join and never hydrate identity
    // documents, evidence URLs or payment details for this progress projection.
    const users: User[] = [];
    for (let offset = 0; offset < phones.length; offset += 200) {
      const rows = await (manager?.getRepository(User) ?? this.users).query(`SELECT u.id,u.phone,u.role,u.status,u."isActive",u."driverOnboardingRequestedAt",
        k.id AS "kycId", k."createdAt" AS "kycCreatedAt", k.provider AS "kycProvider", k.status AS "kycStatus",
        k."diditSessionStatus", EXISTS (SELECT 1 FROM vehicles v WHERE v."ownerId"=u.id AND v."isActive"=true) AS "hasVehicle"
        FROM users u LEFT JOIN LATERAL (SELECT id,"createdAt",provider,status,"diditSessionStatus"
          FROM kyc_documents WHERE "userId"=u.id ORDER BY "createdAt" DESC,id DESC LIMIT 1) k ON true
        WHERE u.phone=ANY($1::varchar[])`, [phones.slice(offset, offset + 200)]);
      for (const row of rows) users.push({ ...row,
        kycDocuments: row.kycId ? [{ id: row.kycId, createdAt: row.kycCreatedAt, provider: row.kycProvider, status: row.kycStatus, diditSessionStatus: row.diditSessionStatus }] : [],
        vehicles: row.hasVehicle ? [{ ownerId: row.id, isActive: true }] : [],
      } as User);
    }
    const byPhone = new Map(users.map((user) => [canonicalFieldPhone(user.phone), user]));
    const ids = users.map((user) => user.id);
    const firstTrips = ids.length ? await (manager?.getRepository(Trip) ?? this.trips).createQueryBuilder('trip')
      .select('trip.driverId', 'driverId').addSelect('MIN(trip.completedAt)', 'firstTripAt')
      .where('trip.driverId IN (:...ids)', { ids }).andWhere('trip.status = :status', { status: TripStatus.COMPLETED })
      .andWhere('trip.completedAt IS NOT NULL').groupBy('trip.driverId').getRawMany<{ driverId: string; firstTripAt: Date }>() : [];
    const tripByUser = new Map(firstTrips.map((trip) => [trip.driverId, trip.firstTripAt]));
    return leads.map((lead) => {
      const user = byPhone.get(lead.phone);
      const firstTripAt = user ? tripByUser.get(user.id) : undefined;
      let status = 'CONTACTED';
      if (user) {
        const profile = buildProfileState(user);
        status = 'REGISTERED';
        if (profile.driver.requested) {
          status = 'ONBOARDING';
          if (profile.identity.status === 'pending') status = 'KYC_PENDING';
          if (profile.identity.status === 'rejected') status = 'KYC_REJECTED';
          if (profile.identity.status === 'approved') status = 'KYC_APPROVED';
          if (profile.driver.canPublish) status = 'READY_TO_DRIVE';
        }
        if (firstTripAt) status = 'FIRST_TRIP';
      }
      return { id: lead.id, firstName: lead.firstName, lastName: lead.lastName, phone: lead.phone, city: lead.city, agentId: lead.agentId, status, createdAt: lead.createdAt, updatedAt: firstTripAt ?? lead.updatedAt, firstTripAt: firstTripAt ?? null };
    });
  }

  private fieldLeadsQuery(userId: string, organizationId: string, team: boolean, options: FieldLeadPageQuery) {
    const base = this.leads.createQueryBuilder('lead').where('lead."organizationId" = :organizationId', { organizationId })
      .andWhere('lead."createdAt" <= :cutoff', { cutoff: new Date() });
    if (!team) base.andWhere('lead."agentId" = :userId', { userId });
    if (options.id) base.andWhere('lead.id = :leadId', { leadId: options.id });
    const search = (options.search ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    search.split(/\s+/).filter(Boolean).forEach((term, index) => {
      const digits = term.replace(/\D/g, '').replace(/^0/, '');
      base.andWhere(`(translate(lower(concat_ws(' ', lead."firstName", lead."lastName", lead.city)),
        'àâäáãåçéèêëìíîïñòóôöõùúûüýÿÀÂÄÁÃÅÇÉÈÊËÌÍÎÏÑÒÓÔÖÕÙÚÛÜÝŸ', 'aaaaaaceeeeiiiinooooouuuuyyaaaaaaceeeeiiiinooooouuuuyy') LIKE :term${index} ESCAPE '!'
        OR (:digits${index} <> '' AND lead.phone LIKE :phone${index}))`, {
        [`term${index}`]: `%${term.replace(/[!%_]/g, '!$&')}%`, [`digits${index}`]: digits, [`phone${index}`]: `%${digits}%`,
      });
    });
    return base;
  }

  private async *fieldProgressPages(userId: string, organizationId: string, team: boolean, options: FieldLeadPageQuery = {}) {
    const deadline = Date.now() + 10000;
    const base = this.fieldLeadsQuery(userId, organizationId, team, options);
    let cursor: { at: string; id: string } | undefined;
    do {
      if (Date.now() >= deadline) throw new ServiceUnavailableException('Statistiques terrain temporairement indisponibles. Réessayez.');
      const query = base.clone();
      if (cursor) query.andWhere('(lead."createdAt", lead.id) < (:at::timestamp, :cursorId::uuid)', { at: cursor.at, cursorId: cursor.id });
      const { entities, raw, progress } = await this.leads.manager.transaction(async manager => {
        await manager.query(`SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout','500ms',true)`, [`${Math.max(1, Math.min(2500, deadline - Date.now()))}ms`]);
        const rows = await query.setQueryRunner(manager.queryRunner!).addSelect(`to_char(lead."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.US')`, 'cursorAt')
          .orderBy('lead.createdAt', 'DESC').addOrderBy('lead.id', 'DESC').take(200).getRawAndEntities();
        return { ...rows, progress: await this.leadProgress(rows.entities, manager) };
      });
      if (Date.now() >= deadline) throw new ServiceUnavailableException('Statistiques terrain temporairement indisponibles. Réessayez.');
      yield progress;
      if (entities.length < 200) break;
      const next = { at: raw.at(-1).cursorAt as string, id: entities.at(-1)!.id };
      if (next.id === cursor?.id) throw new Error('Field page scan did not advance');
      cursor = next;
    } while (true);
  }

  async fieldLeadsPage(userId: string, organizationId: string, options: FieldLeadPageQuery = {}) {
    const member = await this.fieldMember(userId, organizationId);
    const page = options.page ?? 1, limit = Math.min(100, options.limit ?? 25);
    const team = member.role !== 'FIELD_AGENT';
    if (!options.status && (!options.filter || options.filter === 'all')) {
      // Name, phone and ownership filters are all SQL predicates. Enrich only this page.
      return this.leads.manager.transaction('REPEATABLE READ', async manager => {
        await manager.query("SET LOCAL statement_timeout='2500ms'; SET LOCAL lock_timeout='500ms'");
        const [rows, total] = await this.fieldLeadsQuery(userId, organizationId, team, options)
          .setQueryRunner(manager.queryRunner!).orderBy('lead.createdAt', 'DESC').addOrderBy('lead.id', 'DESC')
          .skip((page - 1) * limit).take(limit).getManyAndCount();
        const progress = await this.leadProgress(rows, manager);
        return { items: progress.map(({ firstTripAt: _firstTripAt, ...lead }) => lead), total, page, limit };
      });
    }
    const items: Awaited<ReturnType<PartnersService['leadProgress']>> = [];
    let total = 0;
    for await (const batch of this.fieldProgressPages(userId, organizationId, team, options)) {
      for (const lead of batch) {
        if (options.status ? lead.status !== options.status : options.filter === 'done' ? lead.status !== 'FIRST_TRIP' : options.filter === 'progress' && lead.status === 'FIRST_TRIP') continue;
        if (total >= (page - 1) * limit && items.length < limit) items.push(lead);
        total++;
      }
    }
    return { items: items.map(({ firstTripAt: _firstTripAt, ...lead }) => lead), total, page, limit };
  }

  /**
   * Premiers trajets du mois réalisés par les filleuls des agents. Un conducteur déjà démarché par l'équipe
   * est compté avec son dossier : jamais deux fois.
   */
  private async referralFirstTrips(organizationId: string, agentIds: string[], period: string): Promise<number> {
    if (!agentIds.length) return 0;
    const rows: { firstTripAt: Date }[] = await this.leads.manager.query(`SELECT first.at AS "firstTripAt"
      FROM referral_profiles p JOIN users u ON u.id=p."userId"
      CROSS JOIN LATERAL (SELECT MIN(t."completedAt") AS at FROM trips t WHERE t."driverId"=u.id AND t.status='completed') first
      WHERE p."referredByUserId"=ANY($2::uuid[]) AND first.at >= COALESCE(p."referredAt",p."createdAt")
        AND first.at >= date_trunc('month', now()) - interval '2 days'
        AND NOT EXISTS (SELECT 1 FROM partner_field_leads l WHERE l."organizationId"=$1
          AND l.phone='+243' || right(regexp_replace(u.phone,'[^0-9]','','g'),9) AND l."createdAt" <= first.at)`, [organizationId, agentIds]);
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa', year: 'numeric', month: '2-digit' });
    return rows.filter((row) => month.format(new Date(row.firstTripAt)).startsWith(period)).length;
  }

  async overview(userId: string, organizationId: string, view?: 'summary') {
    const member = await this.fieldMember(userId, organizationId);
    const team = member.role !== 'FIELD_AGENT';
    if (view === 'summary') {
      // Reauthorize before cache lookup. Role changes cannot reuse team-scoped data.
      const key = `field-summary:v1:${organizationId}:${userId}:${member.role}`;
      const summary = await this.fieldReads.run(key, async () => {
        const cached = await this.cache?.get<ReturnType<ReturnType<typeof fieldSummaryAccumulator>['result']>>(key);
        if (cached) return cached;
        const accumulator = fieldSummaryAccumulator(userId);
        for await (const batch of this.fieldProgressPages(userId, organizationId, team)) for (const lead of batch) accumulator.add(lead);
        const result = accumulator.result();
        await this.cache?.set(key, result, 30);
        return result;
      });
      const target = await this.targets.findOneBy({ organizationId, agentId: userId, period: summary.period });
      const achieved = target ? summary.achieved + await this.referralFirstTrips(organizationId, [userId], summary.period) : summary.achieved;
      return { target: target ? { period: summary.period, goal: target.goal, achieved } : null,
        zones: member.zones ?? [], leads: [], summary: { ...summary, achieved } };
    }
    // Bound the legacy preview while retaining the goal across all pages.
    const progress: Awaited<ReturnType<PartnersService['leadProgress']>> = [];
    const accumulator = fieldSummaryAccumulator(userId);
    for await (const batch of this.fieldProgressPages(userId, organizationId, team)) {
      for (const lead of batch) accumulator.add(lead);
      if (progress.length < 100) progress.push(...batch.slice(0, 100 - progress.length));
    }
    const { period, achieved, total } = accumulator.result();
    const target = await this.targets.findOneBy({ organizationId, agentId: userId, period });
    const referred = target ? await this.referralFirstTrips(organizationId, [userId], period) : 0;
    return { target: target ? { period, goal: target.goal, achieved: achieved + referred } : null,
      zones: member.zones ?? [], leads: progress.map(({ firstTripAt: _firstTripAt, ...lead }) => lead),
      total, hasMore: total > progress.length };
  }

  async fieldTeam(userId: string, organizationId: string) {
    const actor = await this.fieldMember(userId, organizationId);
    return this.buildFieldTeam(organizationId, actor.organization, actor.role);
  }

  async adminFieldTeam(organizationId: string) {
    const organization = await this.organizations.findOneBy({ id: organizationId });
    if (!organization?.partnerTypes.some((type) => type.type === 'FIELD_MARKETING')) throw new NotFoundException('Équipe terrain inconnue');
    return this.buildFieldTeam(organizationId, organization, 'ZWANGA_ADMIN');
  }

  private async buildFieldTeam(organizationId: string, organization: PartnerOrganization, myRole: string) {
    const members = await this.members.find({
      where: { organizationId, status: 'ACTIVE' }, relations: { user: true },
      select: { id: true, userId: true, role: true, zones: true, user: { firstName: true, lastName: true } },
      order: { createdAt: 'ASC' },
    });
    const agentIds = members.filter((member) => ['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role)).map((member) => member.userId);
    const period = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    const targets = agentIds.length ? await this.targets.findBy({ organizationId, period, agentId: In(agentIds) }) : [];
    const totals = { contacted: 0, registered: 0, kycApproved: 0, readyToDrive: 0, firstTrips: 0 };
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kinshasa', year: 'numeric', month: '2-digit' });
    for await (const batch of this.fieldProgressPages('', organizationId, true)) {
      for (const lead of batch) {
        totals.contacted++;
        if (lead.status !== 'CONTACTED') totals.registered++;
        if (['KYC_APPROVED', 'READY_TO_DRIVE', 'FIRST_TRIP'].includes(lead.status)) totals.kycApproved++;
        if (['READY_TO_DRIVE', 'FIRST_TRIP'].includes(lead.status)) totals.readyToDrive++;
        if (lead.firstTripAt && new Date(lead.firstTripAt).getTime() >= new Date(lead.createdAt).getTime() && month.format(new Date(lead.firstTripAt)).startsWith(period)) totals.firstTrips++;
      }
    }
    totals.firstTrips += await this.referralFirstTrips(organizationId, agentIds, period);
    return {
      organization: { id: organizationId, displayName: organization.displayName, status: organization.status },
      myRole,
      members: members.map((member) => ({ userId: member.userId, name: [member.user?.firstName, member.user?.lastName].filter(Boolean).join(' ') || 'Agent', role: member.role, zones: member.zones ?? [] })),
      performance: {
        period, agents: agentIds.length, ...totals,
        targetGoal: targets.length ? targets.reduce((total, target) => total + target.goal, 0) : null,
        targetsDefined: targets.length,
      },
    };
  }

  async fieldEarnings(userId: string, organizationId: string) {
    await this.fieldMember(userId, organizationId);
    const summary = await this.referrals!.getSummary(userId);
    return { balances: summary.balances, referralCount: summary.referralCount, rewardCount: summary.rewardCount };
  }

  async fieldZonesLive(userId: string, organizationId: string) {
    // Live locations require an active organization; historical read access is insufficient.
    const member = await this.fieldMember(userId, organizationId, true);
    const coverage = member.coverage ? fieldCoverage(member.coverage) : null;
    const drivers = coverage ? await this.members.manager.transaction(async manager => {
      await manager.query("SELECT set_config('statement_timeout','4000ms',true)");
      return fieldZoneDrivers(manager, userId, coverage);
    }) : [];
    Logger.log(`FIELD_ZONE_READ agent=${userId} organization=${organizationId} count=${drivers.length}`, 'PartnersService');
    return { coverage, zones: member.zones ?? [], drivers, generatedAt: new Date().toISOString(),
      maxAgeSeconds: FIELD_LOCATION_MAX_AGE_SECONDS, coordinateDecimals: 2 };
  }

  async setFieldZones(organizationId: string, agentId: string, dto: SetFieldZonesDto, managerId?: string) {
    const member = await this.members.findOne({ where: { organizationId, userId: agentId, status: 'ACTIVE' }, relations: { organization: true } });
    if (!member || !['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role) || member.organization.status !== 'ACTIVE' || !member.organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING' && type.status === 'ACTIVE')) throw new NotFoundException('Agent terrain inconnu');
    const zones = dto.zones.map((zone) => zone.trim()).filter(Boolean);
    if (zones.length !== dto.zones.length || new Set(zones.map((zone) => zone.toLocaleLowerCase('fr-FR'))).size !== zones.length) throw new BadRequestException('Zones invalides ou en double');
    member.zones = zones;
    if (dto.coverage !== undefined) member.coverage = fieldCoverage(dto.coverage);
    if (managerId) await this.managerWrite(managerId, (manager) => manager.getRepository(PartnerMember).save(member),
      { action: 'field.zones', target: agentId, detail: { organizationId, zones, coverage: dto.coverage !== undefined } });
    else await this.members.save(member);
    return { agentId, zones, ...(dto.coverage !== undefined ? { coverage: member.coverage } : {}) };
  }

  async createLead(userId: string, organizationId: string, dto: CreateFieldLeadDto) {
    await this.fieldMember(userId, organizationId, true);
    const phone = canonicalFieldPhone(dto.phone);
    if (await this.leads.exists({ where: { organizationId, phone } })) throw new ConflictException('Conducteur déjà démarché');
    const lead = await this.leads.save(this.leads.create({ organizationId, agentId: userId, firstName: dto.firstName.trim(), lastName: dto.lastName.trim(), phone, city: dto.city.trim() }));
    return (await this.leadProgress([lead]))[0];
  }

  async setTarget(organizationId: string, agentId: string, dto: SetFieldTargetDto, managerId?: string) {
    const member = await this.members.findOne({ where: { organizationId, userId: agentId, status: 'ACTIVE' }, relations: { organization: true } });
    if (!member || !['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role) || member.organization.status !== 'ACTIVE' || !member.organization.partnerTypes.some((type) => type.type === 'FIELD_MARKETING' && type.status === 'ACTIVE')) throw new NotFoundException('Agent terrain inconnu');
    const save = async (targets: Repository<PartnerFieldTarget>) => {
      let target = await targets.findOneBy({ organizationId, agentId, period: dto.period });
      target ??= targets.create({ organizationId, agentId, period: dto.period });
      target.goal = dto.goal;
      return targets.save(target);
    };
    if (!managerId) return save(this.targets);
    return this.managerWrite(managerId, (manager) => save(manager.getRepository(PartnerFieldTarget)),
      { action: 'field.target', target: agentId, detail: { organizationId, period: dto.period, goal: dto.goal } });
  }

  /**
   * Écriture du responsable marketing : compte revérifié en base, puis la
   * modification et sa trace dans le journal marketing réussissent ensemble.
   */
  private managerWrite<T>(managerId: string, write: (manager: EntityManager) => Promise<T>, audit: { action: string; target: string; detail: object }) {
    return this.members.manager.transaction(async (manager) => {
      const [user] = await manager.query(`SELECT role,status,"isActive","passwordChangeRequired" FROM users WHERE id=$1 AND "deletedAt" IS NULL FOR SHARE`, [managerId]);
      if (user?.role !== UserRole.MARKETING_MANAGER || !user.isActive || user.status !== 'active' || user.passwordChangeRequired !== false) throw new ForbiddenException('Responsable marketing inactif.');
      const result = await write(manager);
      await manager.query(`INSERT INTO marketing_audit ("actorId",action,"targetId",detail) VALUES ($1,$2,$3,$4)`, [managerId, audit.action, audit.target, JSON.stringify(audit.detail)]);
      return result;
    });
  }

  private ticketView(ticket: PartnerFieldTicket) {
    return { id: ticket.id, subject: ticket.supportTicket.subject.replace(/^\[Terrain\] /, ''), message: ticket.message, category: ticket.category, status: ticket.supportTicket.status.toUpperCase(), createdAt: ticket.createdAt, authorId: ticket.authorId };
  }

  async listTickets(userId: string, organizationId: string) {
    const member = await this.fieldMember(userId, organizationId);
    const items = await this.tickets.find({ where: member.role === 'FIELD_AGENT' ? { organizationId, authorId: userId } : { organizationId }, relations: { supportTicket: true }, order: { createdAt: 'DESC' } });
    return { items: items.map((ticket) => this.ticketView(ticket)) };
  }

  async createTicket(userId: string, organizationId: string, dto: CreateFieldTicketDto) {
    const member = await this.fieldMember(userId, organizationId, true);
    if (dto.leadId) {
      const lead = await this.leads.findOneBy({ id: dto.leadId, organizationId });
      if (!lead || (member.role === 'FIELD_AGENT' && lead.agentId !== userId)) throw new ForbiddenException('Conducteur inaccessible');
    }
    const subject = `[Terrain] ${dto.subject.trim()}`.slice(0, 120);
    return this.tickets.manager.transaction(async manager => {
      const tickets = manager.getRepository(PartnerFieldTicket);
      const supportTicket = await this.support.createTicketInTransaction(manager, userId, { subject, message: dto.message.trim(), category: SupportTicketCategory.OTHER, priority: SupportTicketPriority.MEDIUM });
      const ticket = await tickets.save(tickets.create({ organizationId, authorId: userId, supportTicketId: supportTicket.id, leadId: dto.leadId ?? null, category: dto.category, message: dto.message.trim() }));
      ticket.supportTicket = supportTicket;
      return this.ticketView(ticket);
    });
  }
}
