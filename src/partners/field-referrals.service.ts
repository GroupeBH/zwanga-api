import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ReferralsService } from '../referrals/referrals.service';
import { User } from '../users/entities/user.entity';
import { buildProfileState } from '../users/profile-state';
import {
  FieldReferralsQuery,
  FieldReferralTripsQuery,
} from './field-referrals.dto';
import { whatsappNumber } from './field-phone';
import { PartnersService } from './partners.service';

type ReferralRow = {
  profileId: string;
  userId: string;
  firstName: string | null;
  lastName: string | null;
  referredAt: Date;
  role: string;
  status: string;
  isActive: boolean;
  driverOnboardingRequestedAt: Date | null;
  kycId: string | null;
  kycCreatedAt: Date | null;
  kycProvider: string | null;
  kycStatus: string | null;
  diditSessionStatus: string | null;
  hasVehicle: boolean;
  completedTrips: number;
  firstTripAt: Date | null;
  lastTripAt: Date | null;
};

const NO_EARNINGS = {
  rewardCount: 0,
  earnedTokens: 0,
  pendingTokens: 0,
  releasedTokens: 0,
  reversedTokens: 0,
  earnedAmount: 0,
  currency: null as string | null,
};

const normalize = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/** Même calcul que le profil de l'application : « active » = identité approuvée, véhicule actif, compte conducteur. */
function referralView(row: ReferralRow) {
  const profile = buildProfileState({
    id: row.userId,
    role: row.role,
    status: row.status,
    isActive: row.isActive,
    driverOnboardingRequestedAt: row.driverOnboardingRequestedAt,
    kycDocuments: row.kycId
      ? [
          {
            id: row.kycId,
            createdAt: row.kycCreatedAt,
            provider: row.kycProvider,
            status: row.kycStatus,
            diditSessionStatus: row.diditSessionStatus,
          },
        ]
      : [],
    vehicles: row.hasVehicle ? [{ ownerId: row.userId, isActive: true }] : [],
  } as unknown as User);
  return {
    userId: row.userId,
    firstName: row.firstName ?? '',
    // Nom complet et téléphone restent privés (§2.2) : le contact passe par la messagerie Zwanga.
    lastNameInitial: row.lastName
      ? `${row.lastName.charAt(0).toUpperCase()}.`
      : '',
    driverStatus: profile.driver.status,
    identityStatus: profile.identity.status,
    confirmedDriver: profile.driver.canPublish,
    referredAt: row.referredAt,
    completedTrips: row.completedTrips,
    firstTripAt: row.firstTripAt,
    lastTripAt: row.lastTripAt,
  };
}

type ReferralView = ReturnType<typeof referralView>;

const inProgress = (item: ReferralView) =>
  !['active', 'not_requested', 'restricted'].includes(item.driverStatus);

@Injectable()
export class FieldReferralsService {
  private readonly logger = new Logger(FieldReferralsService.name);

  constructor(
    private readonly db: DataSource,
    private readonly partners: PartnersService,
    private readonly referrals: ReferralsService,
  ) {}

  /** Filleuls directs de l'agent, sans document d'identité ni donnée de paiement. */
  private async read(referrerId: string, referredId?: string) {
    return this.db.transaction(async (manager) => {
      await manager.query(
        `SELECT set_config('statement_timeout','5000ms',true)`,
      );
      return manager.query<ReferralRow[]>(
        `SELECT p.id AS "profileId", p."userId", u."firstName", u."lastName",
          COALESCE(p."referredAt", p."createdAt") AS "referredAt",
          u.role, u.status, u."isActive", u."driverOnboardingRequestedAt",
          k.id AS "kycId", k."createdAt" AS "kycCreatedAt", k.provider AS "kycProvider",
          k.status AS "kycStatus", k."diditSessionStatus",
          EXISTS (SELECT 1 FROM vehicles v WHERE v."ownerId"=u.id AND v."isActive"=true) AS "hasVehicle",
          t.total AS "completedTrips", t."firstTripAt", t."lastTripAt"
        FROM referral_profiles p
        JOIN users u ON u.id=p."userId"
        LEFT JOIN LATERAL (SELECT id,"createdAt",provider,status,"diditSessionStatus"
          FROM kyc_documents WHERE "userId"=u.id ORDER BY "createdAt" DESC,id DESC LIMIT 1) k ON true
        CROSS JOIN LATERAL (SELECT COUNT(*)::int AS total, MIN("completedAt") AS "firstTripAt", MAX("completedAt") AS "lastTripAt"
          FROM trips WHERE "driverId"=u.id AND status='completed') t
        WHERE p."referredByUserId"=$1 AND ($2::uuid IS NULL OR p."userId"=$2::uuid)
          AND u.role IN ('driver','passenger')
        ORDER BY COALESCE(p."referredAt", p."createdAt") DESC, p.id DESC`,
        [referrerId, referredId ?? null],
      );
    });
  }

  private async own(
    userId: string,
    organizationId: string,
    referredId: string,
  ) {
    await this.partners.fieldMember(userId, organizationId);
    const [row] = await this.read(userId, referredId);
    // Même réponse pour un compte inconnu et pour le filleul d'un autre agent.
    if (!row) throw new NotFoundException('Filleul introuvable.');
    return row;
  }

  async list(
    userId: string,
    organizationId: string,
    query: FieldReferralsQuery,
  ) {
    await this.partners.fieldMember(userId, organizationId);
    const rows = (await this.read(userId)).map((row) => ({
      profileId: row.profileId,
      view: referralView(row),
    }));
    const terms = normalize(query.search ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const matching = rows.filter(({ view }) => {
      if (query.filter === 'drivers' && !view.confirmedDriver) return false;
      if (query.filter === 'progress' && !inProgress(view)) return false;
      const name = normalize(`${view.firstName} ${view.lastNameInitial}`);
      return terms.every((term) => name.includes(term));
    });
    const page = matching.slice(
      (query.page - 1) * query.limit,
      query.page * query.limit,
    );
    const earnings = new Map(
      page.length
        ? (
            await this.referrals.getReferrals(
              userId,
              page.map((item) => item.profileId),
            )
          ).map((item) => [item.userId, item.earnings])
        : [],
    );
    return {
      items: page.map(({ view }) => ({
        ...view,
        earnings: earnings.get(view.userId) ?? NO_EARNINGS,
      })),
      total: matching.length,
      page: query.page,
      limit: query.limit,
      counts: {
        all: rows.length,
        drivers: rows.filter(({ view }) => view.confirmedDriver).length,
        progress: rows.filter(({ view }) => inProgress(view)).length,
      },
    };
  }

  /**
   * Numéro WhatsApp d'un filleul, lu au clic seulement : le lien wa.me le rend visible à l'agent.
   * Écriture (organisation ACTIVE) car c'est une prise de contact, journalisée sans le numéro.
   */
  async contact(userId: string, organizationId: string, referredId: string) {
    await this.partners.fieldMember(userId, organizationId, true);
    const [row] = await this.read(userId, referredId);
    if (!row || referralView(row).driverStatus === 'restricted') {
      throw new NotFoundException('Filleul introuvable.');
    }
    const [account] = await this.db.query<{ phone: string | null }[]>(
      `SELECT u.phone FROM users u
       JOIN referral_profiles p ON p."userId"=u.id
       WHERE u.id=$1 AND p."referredByUserId"=$2 AND u.role IN ('driver','passenger')
         AND u."isActive" AND u.status NOT IN ('suspended','inactive')`,
      [referredId, userId],
    );
    const number = whatsappNumber(account?.phone);
    if (!number) {
      throw new NotFoundException('Numéro WhatsApp indisponible.');
    }
    this.logger.log(
      `Field referral contact read: agent=${userId} organization=${organizationId} referral=${referredId}`,
    );
    return { whatsappNumber: number };
  }

  async detail(userId: string, organizationId: string, referredId: string) {
    const row = await this.own(userId, organizationId, referredId);
    const view = referralView(row);
    const [[account], vehicles, rewards, [summary]] = await Promise.all([
      this.db.query<
        {
          driverCategory: string | null;
          createdAt: Date;
          averageRating: number | null;
          totalRatings: number;
        }[]
      >(
        `SELECT u."driverCategory", u."createdAt",
          (SELECT ROUND(AVG(r.rating),1)::float FROM ratings r WHERE r."ratedUserId"=u.id) AS "averageRating",
          (SELECT COUNT(*)::int FROM ratings r WHERE r."ratedUserId"=u.id) AS "totalRatings"
        FROM users u WHERE u.id=$1`,
        [referredId],
      ),
      view.confirmedDriver
        ? this.db.query<
            {
              type: string;
              brand: string;
              model: string;
              color: string;
              licensePlate: string;
            }[]
          >(
            `SELECT type, brand, model, color, '•••' || right("licensePlate", 2) AS "licensePlate" FROM vehicles
            WHERE "ownerId"=$1 AND "isActive"=true ORDER BY "createdAt",id LIMIT 12`,
            [referredId],
          )
        : [],
      // Seulement la part de l'agent : ni le montant payé par le filleul, ni son trajet.
      this.db.query<
        {
          id: string;
          sourceType: string;
          rewardTokens: string;
          status: string;
          createdAt: Date;
          holdUntil: Date;
        }[]
      >(
        `SELECT id, "sourceType", "rewardTokens", status, "createdAt", "holdUntil" FROM referral_rewards
        WHERE "referrerUserId"=$1 AND "referredUserId"=$2 ORDER BY "createdAt" DESC,id DESC LIMIT 20`,
        [userId, referredId],
      ),
      this.referrals.getReferrals(userId, [row.profileId]),
    ]);
    return {
      ...view,
      driverCategory: account.driverCategory,
      memberSince: account.createdAt,
      averageRating: account.averageRating,
      totalRatings: account.totalRatings,
      vehicles,
      rewardWindowEndsAt: summary?.rewardWindowEndsAt ?? null,
      earnings: summary?.earnings ?? NO_EARNINGS,
      rewards: rewards.map((reward) => ({
        ...reward,
        rewardTokens: Number(reward.rewardTokens),
      })),
    };
  }

  /** Trajets terminés comme conducteur ; les déplacements du filleul passager ne sont jamais exposés. */
  async trips(
    userId: string,
    organizationId: string,
    referredId: string,
    query: FieldReferralTripsQuery,
  ) {
    const row = await this.own(userId, organizationId, referredId);
    const items = await this.db.query<
      {
        id: string;
        isPrivate: boolean;
        departureLocation: string | null;
        arrivalLocation: string | null;
        departureDate: Date;
        completedAt: Date | null;
        passengers: number;
      }[]
    >(
      `SELECT t.id, t."isPrivate",
        CASE WHEN t."isPrivate" THEN NULL ELSE t."departureLocation" END AS "departureLocation",
        CASE WHEN t."isPrivate" THEN NULL ELSE t."arrivalLocation" END AS "arrivalLocation",
        t."departureDate", t."completedAt",
        (SELECT COALESCE(SUM(b."numberOfSeats"),0)::int FROM bookings b WHERE b."tripId"=t.id AND b.status='completed') AS passengers
      FROM trips t WHERE t."driverId"=$1 AND t.status='completed'
      ORDER BY t."departureDate" DESC, t.id DESC LIMIT $2 OFFSET $3`,
      [referredId, query.limit, (query.page - 1) * query.limit],
    );
    return {
      items,
      total: row.completedTrips,
      page: query.page,
      limit: query.limit,
    };
  }
}
