import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ReferralsService } from '../referrals/referrals.service';
import { UserStatus } from '../users/entities/user.entity';
import { PartnersService } from './partners.service';
import { notifyFieldRequestCreated, notifyFieldRequestReviewed } from './field-request-notifications';
import { AdminFieldRequestsQuery, CreateFieldRequestDto, FieldRequestsQuery, ReferralCandidatesQuery, ReviewFieldRequestDto } from './field-management.dto';

const PAGE_SIZE = 20;
const requestSelect = (agentView = false) => `SELECT r.*, m."userId" AS "agentId", concat_ws(' ',a."firstName",a."lastName") AS "agentName",
  m."organizationId",o."displayName" AS "organizationName", concat_ws(' ',reviewer."firstName",reviewer."lastName") AS "reviewerName",
  t."firstName" AS "targetFirstName", ${agentView ? `upper(left(t."lastName",1)) || '.'` : 't."lastName"'} AS "targetLastName"
  FROM partner_field_requests r JOIN partner_members m ON m.id=r."memberId"
  JOIN users a ON a.id=m."userId" JOIN partner_organizations o ON o.id=m."organizationId"
  LEFT JOIN users reviewer ON reviewer.id=r."reviewedBy" LEFT JOIN users t ON t.id=r."targetUserId"`;

@Injectable()
export class FieldRequestsService {
  constructor(private readonly db: DataSource, private readonly partners: PartnersService, private readonly referrals: ReferralsService) {}

  private async agent(userId: string, organizationId: string, write = false) {
    const member = await this.partners.fieldMember(userId, organizationId, write);
    if (!['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role)) throw new ForbiddenException('Agent terrain requis.');
    return member;
  }

  async candidates(userId: string, organizationId: string, query: ReferralCandidatesQuery) {
    await this.agent(userId, organizationId, true);
    const words = query.search.trim().split(/[\s-]+/).filter(Boolean);
    if (words.length < 2 || words.some(word => word.length < 2) ||
        !words.some(a => words.some(b => !a.toLowerCase().startsWith(b.toLowerCase()) &&
          !b.toLowerCase().startsWith(a.toLowerCase()))) ||
        words.join('').length < 6) {
      throw new BadRequestException('Saisissez deux parties distinctes du nom, six caractères au total minimum.');
    }
    const page = query.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > 3) throw new BadRequestException('Précisez votre recherche.');
    // Match prefixes of separate name components in either order. No wildcard expansion.
    const conditions = words.map((_, i) => `EXISTS (
      SELECT 1 FROM regexp_split_to_table(lower(concat_ws(' ',u."firstName",u."lastName")), '[[:space:]-]+') part
      WHERE starts_with(part,lower($${i + 2})))`).join(' AND ');
    const items = await this.db.query(`SELECT u.id AS "userId",u."firstName",upper(left(u."lastName",1)) || '.' AS "lastName"
      FROM users u WHERE u.id<>$1 AND u.role IN ('driver','passenger') AND u."isActive"=true AND u.status='active' AND ${conditions}
      AND NOT EXISTS (SELECT 1 FROM referral_profiles p WHERE p."userId"=u.id AND p."referredByUserId" IS NOT NULL)
      ORDER BY u."lastName",u."firstName",u.id LIMIT 11 OFFSET $${words.length + 2}`,
      [userId, ...words, (page - 1) * 10]);
    return { items: items.slice(0, 10), hasMore: page < 3 && items.length > 10, page };
  }

  async list(userId: string, organizationId: string, query: FieldRequestsQuery) {
    await this.agent(userId, organizationId);
    return this.read(organizationId, query, userId);
  }

  async read(organizationId: string, query: FieldRequestsQuery, agentId?: string) {
    const params: unknown[] = [organizationId];
    const where = ['m."organizationId"=$1'];
    for (const [column, value] of [['m."userId"', agentId], ['r.kind', query.kind], ['r.status', query.status]]) {
      if (value) { params.push(value); where.push(`${column}=$${params.length}`); }
    }
    const page = query.page ?? 1;
    params.push((page - 1) * PAGE_SIZE);
    const items = await this.db.query(`${requestSelect(Boolean(agentId))} WHERE ${where.join(' AND ')} ORDER BY r."createdAt" DESC,r.id DESC LIMIT ${PAGE_SIZE + 1} OFFSET $${params.length}`, params);
    return { items: items.slice(0, PAGE_SIZE), hasMore: items.length > PAGE_SIZE, page };
  }

  async inbox(query: AdminFieldRequestsQuery) {
    const params: unknown[] = [], where: string[] = [];
    for (const [column, value] of [['r.kind', query.kind], ['r.status', query.status], ['r.id', query.requestId]]) {
      if (value) { params.push(value); where.push(`${column}=$${params.length}`); }
    }
    if (query.search) { params.push(query.search); where.push(`position(lower($${params.length}) in lower(concat_ws(' ',a."firstName",a."lastName",t."firstName",t."lastName",o."displayName")))>0`); }
    const sql = `${requestSelect()}${where.length ? ' WHERE '+where.join(' AND ') : ''}`;
    const page = query.page ?? 1;
    const [items, [count], [pending]] = await Promise.all([
      this.db.query(`${sql} ORDER BY r."createdAt" DESC,r.id DESC LIMIT ${PAGE_SIZE} OFFSET $${params.length+1}`, [...params,(page-1)*PAGE_SIZE]),
      this.db.query(`SELECT count(*)::int AS total FROM (${sql}) requests`,params),
      this.db.query(`SELECT count(*)::int AS total FROM partner_field_requests WHERE status='PENDING'`),
    ]);
    return {items,total:count.total,pendingCount:pending.total,page,hasMore:page*PAGE_SIZE<count.total};
  }

  private async lockActiveAgent(manager: EntityManager, memberId: string) {
    const [member] = await manager.query(`SELECT m.*,o.status AS "orgStatus",o."partnerTypes",u."isActive",u.status AS "userStatus",concat_ws(' ',u."firstName",u."lastName") AS "agentName"
      FROM partner_members m JOIN partner_organizations o ON o.id=m."organizationId" JOIN users u ON u.id=m."userId"
      WHERE m.id=$1 FOR UPDATE OF m`, [memberId]);
    if (!member || member.status !== 'ACTIVE' || !['FIELD_AGENT', 'FIELD_SUPERVISOR'].includes(member.role) || member.orgStatus !== 'ACTIVE' ||
      !member.partnerTypes.some((t: { type: string; status: string }) => t.type === 'FIELD_MARKETING' && t.status === 'ACTIVE')) {
      throw new ConflictException('L’agent et son équipe doivent être actifs.');
    }
    // Requests do not require KYC. pending_kyc is not an account suspension,
    // including legacy accounts whose identity has already been approved.
    if (!member.isActive || ![UserStatus.ACTIVE, UserStatus.PENDING_KYC].includes(member.userStatus)) {
      throw new ConflictException('Le compte de l’agent est suspendu ou désactivé.');
    }
    return member;
  }

  async create(userId: string, organizationId: string, dto: CreateFieldRequestDto) {
    const member = await this.agent(userId, organizationId, true);
    if (dto.kind === 'CARD_CHANGE' && dto.targetUserId) throw new BadRequestException('Une correction concerne uniquement votre carte.');
    return this.db.transaction(async manager => {
      const activeAgent = await this.lockActiveAgent(manager, member.id);
      if (dto.kind === 'REFERRAL_CLAIM') {
        if (dto.targetUserId === userId) throw new BadRequestException('Vous ne pouvez pas vous réclamer comme filleul.');
        const [target] = await manager.query(`SELECT u.id,p."referredByUserId" FROM users u LEFT JOIN referral_profiles p ON p."userId"=u.id
          WHERE u.id=$1 AND u.role IN ('driver','passenger') AND u."isActive"=true AND u.status='active'`, [dto.targetUserId]);
        if (!target) throw new NotFoundException('Utilisateur introuvable.');
        if (target.referredByUserId) throw new ConflictException('Cet utilisateur a déjà un parrain.');
      }
      const [created] = await manager.query(`INSERT INTO partner_field_requests("memberId",kind,"targetUserId",message) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *`,
        [member.id, dto.kind, dto.targetUserId ?? null, dto.message.trim()]);
      if (created) {
        await notifyFieldRequestCreated(manager, created, organizationId, activeAgent.agentName);
        return created;
      }
      const [existing] = await manager.query(`SELECT * FROM partner_field_requests WHERE "memberId"=$1 AND kind=$2 AND "targetUserId" IS NOT DISTINCT FROM $3::uuid AND status='PENDING'`, [member.id, dto.kind, dto.targetUserId ?? null]);
      return existing;
    });
  }

  async review(adminId: string, organizationId: string, requestId: string, dto: ReviewFieldRequestDto) {
    return this.db.transaction(async manager => {
      const [request] = await manager.query(`SELECT r.* FROM partner_field_requests r JOIN partner_members m ON m.id=r."memberId"
        WHERE r.id=$1 AND m."organizationId"=$2 FOR UPDATE OF r`, [requestId, organizationId]);
      if (!request) throw new NotFoundException('Demande introuvable.');
      if (request.status !== 'PENDING') {
        if (request.status === dto.status) return request;
        throw new ConflictException('Cette demande a déjà été traitée.');
      }
      if (dto.status === 'APPROVED') {
        const member = await this.lockActiveAgent(manager, request.memberId);
        if (request.kind === 'REFERRAL_CLAIM') {
          // Existing attribution policy: no overwrite, self-attribution, cycle or signup bonus.
          // Both the attachment and this decision commit (or roll back) together.
          const [target] = await manager.query(`SELECT id FROM users WHERE id=$1 AND role IN ('driver','passenger') AND "isActive"=true AND status='active'`, [request.targetUserId]);
          if (!target) throw new ConflictException('Le compte demandé n’est plus actif.');
          await this.referrals.attachUserByAdmin(adminId, request.targetUserId, member.userId, dto.note, manager);
        } else {
          const [saved] = await manager.query(`SELECT m."cardUpdatedAt" > r."createdAt" AS changed FROM partner_members m JOIN partner_field_requests r ON r."memberId"=m.id WHERE r.id=$1`, [requestId]);
          if (!saved?.changed) throw new ConflictException('Enregistrez la correction sur la carte avant de marquer la demande comme traitée.');
        }
      }
      const [[result]] = await manager.query(`UPDATE partner_field_requests SET status=$2,"reviewNote"=$3,"reviewedBy"=$4,"reviewedAt"=now() WHERE id=$1 RETURNING *`, [requestId, dto.status, dto.note.trim(), adminId]);
      await notifyFieldRequestReviewed(manager, request, organizationId, dto.status, dto.note.trim());
      return result;
    });
  }
}
