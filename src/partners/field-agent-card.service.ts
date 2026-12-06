import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { FileUploadService } from '../common/services/file-upload.service';
import { User } from '../users/entities/user.entity';
import { buildProfileState } from '../users/profile-state';
import { publicPhotoUrl } from '../users/public-driver/public-driver.model';
import { PartnersService } from './partners.service';

/** Seuls les rôles qui vont sur le terrain reçoivent une carte d'agent. */
export const FIELD_CARD_ROLES: readonly string[] = [
  'FIELD_AGENT',
  'FIELD_SUPERVISOR',
];

type CardRow = {
  memberId: string;
  userId: string;
  role: string;
  memberStatus: string;
  memberSince: Date;
  organization: string;
  organizationStatus: string;
  fieldActive: boolean;
  firstName: string | null;
  lastName: string | null;
  profilePicture: string | null;
  userRole: string;
  userStatus: string;
  isActive: boolean;
  kycId: string | null;
  kycCreatedAt: Date | null;
  kycProvider: string | null;
  kycStatus: string | null;
  diditSessionStatus: string | null;
};

/** Une seule lecture : adhésion, organisation, compte et dernier dossier d'identité. */
const CARD_QUERY = (where: string) => `
SELECT m.id AS "memberId", m."userId", m.role, m.status AS "memberStatus", m."createdAt" AS "memberSince",
  o."displayName" AS organization, o.status AS "organizationStatus",
  o."partnerTypes" @> '[{"type":"FIELD_MARKETING","status":"ACTIVE"}]'::jsonb AS "fieldActive",
  u."firstName", u."lastName", u."profilePicture", u.role AS "userRole", u.status AS "userStatus", u."isActive",
  k.id AS "kycId", k."createdAt" AS "kycCreatedAt", k.provider AS "kycProvider",
  k.status AS "kycStatus", k."diditSessionStatus"
FROM partner_members m
JOIN partner_organizations o ON o.id=m."organizationId"
JOIN users u ON u.id=m."userId"
LEFT JOIN LATERAL (SELECT id,"createdAt",provider,status,"diditSessionStatus"
  FROM kyc_documents WHERE "userId"=u.id ORDER BY "createdAt" DESC,id DESC LIMIT 1) k ON true
WHERE ${where}`;

const hasText = (value: string | null) => Boolean(value?.trim());

/**
 * Même règle pour l'agent et pour la page publique : une carte n'est valide qu'avec photo, prénom,
 * nom et identité approuvée par Zwanga, une adhésion active et une organisation terrain active.
 */
export function evaluateCard(row: CardRow) {
  const identityStatus = buildProfileState({
    id: row.userId,
    role: row.userRole,
    status: row.userStatus,
    isActive: row.isActive,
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
    vehicles: [],
  } as unknown as User).identity.status;
  const requirements = {
    photo: hasText(row.profilePicture),
    names: hasText(row.firstName) && hasText(row.lastName),
    identity: identityStatus === 'approved',
  };
  const organizationActive =
    row.organizationStatus === 'ACTIVE' && row.fieldActive === true;
  const eligibleRole = FIELD_CARD_ROLES.includes(row.role);
  const accountActive = row.isActive === true && row.userStatus === 'active';
  return {
    identityStatus,
    requirements,
    organizationActive,
    eligibleRole,
    valid:
      row.memberStatus === 'ACTIVE' &&
      organizationActive &&
      eligibleRole &&
      accountActive &&
      requirements.photo &&
      requirements.names &&
      requirements.identity,
  };
}

@Injectable()
export class FieldAgentCardService {
  constructor(
    private readonly db: DataSource,
    private readonly partners: PartnersService,
    private readonly files: FileUploadService,
  ) {}

  /** Jamais de clé S3 brute : seulement une URL HTTPS signée, ou rien. */
  private async photo(row: CardRow) {
    if (!row.profilePicture) return null;
    return publicPhotoUrl(
      await this.files
        .getPresignedUrlIfS3Key(row.profilePicture)
        .catch(() => null),
    );
  }

  /** Carte de l'agent connecté et ce qu'il lui reste à compléter pour l'obtenir. */
  async mine(userId: string, organizationId: string) {
    await this.partners.fieldMember(userId, organizationId);
    const [row] = await this.db.query<CardRow[]>(
      CARD_QUERY(
        `m."userId"=$1 AND m."organizationId"=$2 AND m.status='ACTIVE'`,
      ),
      [userId, organizationId],
    );
    if (!row) throw new NotFoundException('Adhésion introuvable.');
    const card = evaluateCard(row);
    return {
      // L'identifiant n'est donné qu'une fois la carte valide : c'est lui que le QR contient.
      cardId: card.valid ? row.memberId : null,
      valid: card.valid,
      firstName: row.firstName ?? '',
      lastName: row.lastName ?? '',
      photoUrl: await this.photo(row),
      organization: row.organization,
      role: row.role,
      memberSince: row.memberSince,
      identityStatus: card.identityStatus,
      requirements: card.requirements,
      organizationActive: card.organizationActive,
      eligibleRole: card.eligibleRole,
      // Après validation de l'identité, le backend refuse tout changement de nom (support requis).
      namesLocked: card.identityStatus === 'approved',
    };
  }

  /**
   * Vérification publique après lecture du QR. Une carte inconnue ou plus valide donne la même
   * réponse ; ni téléphone, ni nom complet, ni identifiant de compte.
   */
  async verify(cardId: string) {
    const [row] = await this.db.query<CardRow[]>(CARD_QUERY('m.id=$1'), [
      cardId,
    ]);
    if (!row || !evaluateCard(row).valid) {
      throw new NotFoundException('Carte non valide.');
    }
    return {
      firstName: row.firstName!.trim(),
      lastNameInitial: `${row.lastName!.trim().charAt(0).toUpperCase()}.`,
      photoUrl: await this.photo(row),
      organization: row.organization,
      role: row.role,
      memberSince: row.memberSince,
    };
  }
}
