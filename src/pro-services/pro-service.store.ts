import { callbackAction, callbackEvent, callbackReplay, recordCallback, type CallbackProof } from './document-callback';
import { currentPublication, publicIntake } from './document-intake';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import { createDocumentContinuation } from './document-case.continuation';
import { hasOutstandingCase, outstandingCases } from './pro-service-commitment';
import { User, UserStatus } from '../users/entities/user.entity';
import {
  ProServiceCase,
  ProServiceDocument,
  ProServiceEvent,
  ProServiceLedger,
  ProServiceOffering,
} from './pro-service.entities';
import { CreateServiceCaseDto, ListServiceCasesDto, UpdateDocumentCaseDto } from './pro-service.dto';
import { DOCUMENT_OPTIONS } from './pro-service.types';
import { financialSummary } from './pro-service.policy';
import { canEditDocumentCase, documentCaseEditMode, normalizeServiceApplication, sameApplication } from './document-case.policy';
import { defaultDocumentPacks } from './document-pack.defaults';
import { calculateDocumentPack, selectDocumentPack } from './document-pack.calculation';
import { documentPackAnalysis } from './document-pack.analysis';
import { documentPriceRanges, estimateSelectedDocuments } from './document-pricing';
import type { DocumentPackCode } from './document-pack.types';

@Injectable()
export class ProServiceStore {
  constructor(readonly db: DataSource) {}
  async documentPackConfig(manager = this.db.manager, lock = false) {
    const query = manager.getRepository(ProServiceOffering).createQueryBuilder('offering')
      .addSelect('offering.documentPackConfig').where('offering.code = :code', { code: 'documents' });
    if (lock) query.setLock('pessimistic_read');
    const offering = await query.getOne();
    if (!offering) throw new NotFoundException('Service introuvable.');
    return { offering, config: offering.documentPackConfig ?? defaultDocumentPacks() };
  }
  async documentPacks(admin = false) {
    const { offering, config } = await this.documentPackConfig();
    return {
      version: config.version,
      items: config.packs.filter(p => admin || (p.enabled && offering.availability === 'open'))
        .map(p => calculateDocumentPack(config, p.code)),
      ...(admin ? { config, analysis: documentPackAnalysis(config) } : {}),
    };
  }
  async documentPrices(vehicleType?: DocumentPackCode) {
    const { offering, config } = await this.documentPackConfig();
    if (offering.availability !== 'open') throw new ConflictException('Tarifs indisponibles pour ce service.');
    return documentPriceRanges(config, vehicleType);
  }
  async documentEstimate(documents: string[], vehicleType?: DocumentPackCode) {
    const { offering, config } = await this.documentPackConfig();
    if (offering.availability !== 'open') throw new ConflictException('Tarifs indisponibles pour ce service.');
    return estimateSelectedDocuments(config, documents, vehicleType);
  }
  async catalogue(admin = false) {
    const items = await this.db
      .getRepository(ProServiceOffering)
      .find({ order: { code: 'ASC' } });
    const published = await currentPublication(this.db.manager);
    return items.map((item) => ({
      ...(item.code === 'documents' && published?.enabled && { intake: publicIntake(published) }),
      ...(admin && item.code === 'documents' && published && { publication: published }),
      code: item.code,
      name: item.name,
      description: item.code === 'documents'
        ? 'Choisissez vos documents. Zwanga vous appellera pour fixer un rendez-vous.' : item.description,
      availability: item.availability,
      engagementEnabled: Boolean(item.terms),
      ...(item.terms?.documentContract && { documentContractEnabled: true }),
      documentOptions:
        item.code === 'documents'
          ? DOCUMENT_OPTIONS.map(([code, label]) => ({ code, label }))
          : [],
      ...(admin ? { terms: item.terms, updatedAt: item.updatedAt } : {}),
    }));
  }
  async create(dto: CreateServiceCaseDto, ownerId: string | null, proof?: CallbackProof) {
    const repo = this.db.getRepository(ProServiceCase);
    const application = normalizeServiceApplication(dto.serviceCode, dto.application, dto.contactConsent);
    const same = (item: ProServiceCase) => {
      if (
        item.ownerId !== ownerId ||
        item.serviceCode !== dto.serviceCode ||
        JSON.stringify(item.application) !== JSON.stringify(application)
      ) {
        // Compare object keys independently: JSONB does not preserve property order.
        if (
          item.ownerId !== ownerId ||
          item.serviceCode !== dto.serviceCode ||
          !sameApplication(item.application, application)
        ) {
          throw new ConflictException(
            'Cette référence de soumission a déjà été utilisée.',
          );
        }
      }
      return { id: item.id };
    };
    if (proof && (!ownerId || dto.serviceCode !== 'documents' || dto.submissionKey !== proof.requestId))
      throw new BadRequestException('Dossier invalide.');
    const previous = !proof && await repo.findOneBy({ submissionKey: dto.submissionKey });
    if (previous) return same(previous);
    try {
      return await this.db.transaction(async (manager) => {
        // Same lock order as acceptance/linking: account, then dossier. This
        // serializes different submission keys across API tasks, not just double taps.
        if (ownerId) {
          await this.activeUser(manager, ownerId, true);
          if (proof) {
            const saved = await callbackReplay(manager, ownerId, proof);
            if (saved) return saved;
          }
          const replay = await manager.findOneBy(ProServiceCase, { submissionKey: dto.submissionKey });
          if (replay && proof) throw new ConflictException('Référence déjà utilisée.');
          if (replay) return same(replay);
          if (dto.serviceCode === 'documents') await this.assertNoDocumentCase(manager, ownerId);
        }
        const offering = await manager.findOne(ProServiceOffering, {
          where: { code: dto.serviceCode },
          lock: { mode: 'pessimistic_read' },
        });
        if (offering?.availability !== 'open')
          throw new ConflictException(
            'Ce service n’accepte pas de nouvelles demandes.',
          );
        if (!proof && ownerId && dto.serviceCode === 'documents' && (await currentPublication(manager))?.enabled)
          throw new ConflictException('Actualisez votre application pour joindre les pièces et signer avant envoi.');
        if (application.documentPack) {
          const { config } = await this.documentPackConfig(manager, true);
          application.documentPackEstimate = selectDocumentPack(config, application.documentPack, application.documents);
        }
        const item = await manager.save(
          ProServiceCase,
          manager.create(ProServiceCase, {
            serviceCode: dto.serviceCode,
            submissionKey: dto.submissionKey,
            application,
            ownerId,
            origin: ownerId ? 'mobile' : 'web',
            status: 'submitted',
          }),
        );
        await this.audit(manager, item.id, ownerId, 'submitted', {
          origin: item.origin,
          contactConsent: true,
          noticeVersion: 'services-contact-v1',
        });
        if (proof) await recordCallback(manager, ownerId!, item.id, proof);
        return { id: item.id };
      });
    } catch (error) {
      if (error?.code !== '23505') throw error;
      if (proof) {
        const saved = await callbackReplay(this.db.manager, ownerId!, proof);
        if (saved) return saved;
        throw new ConflictException('Référence déjà utilisée.');
      }
      const existing = await repo.findOneBy({
        submissionKey: dto.submissionKey,
      });
      if (!existing) throw error;
      return same(existing);
    }
  }
  async findDocumentCase(manager: EntityManager, ownerId: string) {
    return manager.findOne(ProServiceCase, {
      where: { ownerId, serviceCode: 'documents' },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }
  private openDocumentCase(manager: EntityManager, ownerId: string, signing: boolean, parentId?: string) {
    return manager.findOne(ProServiceCase, {
      where: { ownerId, serviceCode: 'documents', ...(parentId && { id: Not(parentId) }),
        status: Not(In(signing ? ['completed', 'cancelled', 'rejected'] : ['completed', 'cancelled'])) },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }
  async currentDocumentCase(ownerId: string) {
    let item = await this.findDocumentCase(this.db.manager, ownerId);
    if (!item) return { request: null };
    const signing = !!(await currentPublication(this.db.manager))?.enabled;
    // A cancelled file is a history hint, never a substitute for a live
    // request, a reopened older file or a parent still being repaid.
    if (item.status === 'cancelled' || (signing && ['rejected','completed'].includes(item.status))) {
      const active = await this.openDocumentCase(this.db.manager, ownerId, signing) ??
        await outstandingCases(this.db.manager, ownerId).andWhere('c."serviceCode" = :service', { service: 'documents' })
          .orderBy('c.createdAt', 'DESC').getOne();
      if (active) item = active;
      else if (item.status === 'cancelled')
        return { request: null, cancelledRequest: { id: item.id, createdAt: item.createdAt } };
      else return { request: null };
    }
    const appointmentState = !item.quote?.intake ? undefined : item.status === 'accepted' ? 'ratified' :
      item.status !== 'quoted' ? undefined : Date.parse(item.quote.validUntil) <= Date.now() ? 'unavailable' :
        item.quote.intake.appointment?.state ?? 'waiting';
    return { request: { id: item.id, status: item.status, ...(appointmentState && { appointmentState }),
      canEdit: canEditDocumentCase(item, signing) } };
  }
  async assertNoDocumentCase(manager: EntityManager, ownerId: string, parentId?: string) {
    const item = await this.openDocumentCase(manager, ownerId, false, parentId);
    if (item) throw new ConflictException({
      code: 'DOCUMENT_REQUEST_ALREADY_EXISTS',
      existingCaseId: item.id,
      message: 'Vous avez déjà une demande de documents. Modifiez votre demande existante.',
    });
  }
  async updateDocumentCase(id: string, ownerId: string, dto: UpdateDocumentCaseDto, proof?: CallbackProof) {
    const application = normalizeServiceApplication('documents', dto.application, dto.contactConsent);
    return this.db.transaction(async manager => {
      await this.activeUser(manager, ownerId, true);
      const item = await this.requireCase(manager, id, ownerId, true);
      if (proof) {
        if (proof.requestId !== dto.mutationId) throw new BadRequestException('Référence invalide.');
        const saved = await callbackReplay(manager, ownerId, proof);
        if (saved) return saved;
      }
      // Durable receipts make a lost response retry safe even after the team has
      // processed the dossier. Never overwrite newer data on a retry.
      const replay = await manager.getRepository(ProServiceEvent)
        .createQueryBuilder('event')
        .where('event."caseId" = :id AND event."actorId" = :ownerId AND event.action = :action', { id, ownerId, action: 'application_updated' })
        .andWhere("event.detail ->> 'mutationId' = :mutationId", { mutationId: dto.mutationId })
        .getOne();
      if (replay) {
        if (proof || !sameApplication(replay.detail.application as any, application))
          throw new ConflictException('Cette référence de modification a déjà été utilisée.');
        return { id: typeof replay.detail.resultCaseId === 'string' ? replay.detail.resultCaseId : id };
      }
      // Old clients may replay a saved receipt, but may not bypass a published signature policy.
      if (item.serviceCode === 'documents') {
        const offering = await manager.findOne(ProServiceOffering, { where: { code: 'documents' }, lock: { mode: 'pessimistic_read' } });
        if (proof && offering?.availability !== 'open') throw new ConflictException('Les demandes sont suspendues.');
        if (!proof && await callbackEvent(manager, id))
          throw new ConflictException({ code: 'DOCUMENT_REQUEST_CHANGED', message: 'Rouvrez la demande pour vérifier votre identité.' });
        if ((!proof && (await currentPublication(manager))?.enabled) ||
            (item.quote?.intake && (!proof || documentCaseEditMode(item) === 'full')))
          throw new ConflictException({ code: 'DOCUMENT_REQUEST_CHANGED',
            message: 'Rechargez le dossier pour joindre les pièces et signer la modification.' });
      }
      if (!canEditDocumentCase(item, !!proof)) throw new ConflictException({
        code: 'DOCUMENT_REQUEST_NOT_EDITABLE',
        message: 'Cette demande ne peut plus être modifiée. Contactez l’assistance.',
      });
      if (item.updatedAt.getTime() !== Date.parse(dto.expectedUpdatedAt))
        throw new ConflictException({ code: 'DOCUMENT_REQUEST_CHANGED', message: 'La demande a changé. Actualisez le dossier avant de le modifier.' });
      const previousStatus = item.status;
      const editMode = documentCaseEditMode(item);
      // Serialize reopening with fresh submissions on the same account.
      if (previousStatus === 'cancelled')
        await this.assertNoDocumentCase(manager, ownerId, item.application.relatedDocumentCaseId);
      const addedDocuments = application.documents.filter(code => !item.application.documents.includes(code));
      if (editMode === 'add_documents') {
        const original = normalizeServiceApplication('documents', item.application, true);
        if (!sameApplication({ ...application, documents: original.documents }, original) ||
            original.documents.some(code => !application.documents.includes(code)) || !addedDocuments.length)
          throw new ConflictException('Pour ce dossier engagé ou terminé, ajoutez un document sans modifier les informations déjà validées.');
      }
      if (editMode === 'add_documents' || editMode === 'renewal') {
        const child = await createDocumentContinuation(this, manager, item, application, dto, addedDocuments);
        if (proof) await recordCallback(manager, ownerId, child.id, proof, id);
        return child;
      }
      if (application.documentPack && JSON.stringify(application.documentPack) === JSON.stringify(item.application.documentPack) &&
            JSON.stringify(application.documents) === JSON.stringify([...item.application.documents].sort())) {
        if (item.application.documentPackEstimate) application.documentPackEstimate = item.application.documentPackEstimate;
      } else if (application.documentPack) {
        const { config } = await this.documentPackConfig(manager, true);
        application.documentPackEstimate = selectDocumentPack(config, application.documentPack, application.documents);
      }
      const previousCustomerMessage = item.customerMessage;
      if (item.application.relatedDocumentCaseId) application.relatedDocumentCaseId = item.application.relatedDocumentCaseId;
      item.application = application;
      if (editMode === 'full') item.status = 'submitted';
      item.customerMessage = '';
      // Keep the last quote for audit/version monotonicity, but it cannot be
      // accepted until a new quote is issued against this revised application.
      item.updatedAt = new Date(Math.max(Date.now(), item.updatedAt.getTime() + 1));
      await manager.save(item);
      await this.audit(manager, id, ownerId, 'application_updated', {
        mutationId: dto.mutationId, application, previousStatus,
        editMode, addedDocuments, previousCustomerMessage,
        invalidatedQuoteVersion: editMode === 'full' ? item.quote?.version ?? null : null, contactConsent: true,
      });
      if (proof) await recordCallback(manager, ownerId, id, proof, id);
      return { id };
    });
  }
  async activeUser(manager: EntityManager, id: string, lock = false) {
    const user = await manager.findOne(User, {
      where: { id },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (
      !user?.isActive ||
      user.status === UserStatus.SUSPENDED ||
      user.status === UserStatus.INACTIVE
    ) {
      throw new BadRequestException(
        'Ce compte ne peut pas engager cette démarche.',
      );
    }
    return user;
  }
  async list(query: ListServiceCasesDto, ownerId?: string) {
    const builder = this.db
      .getRepository(ProServiceCase)
      .createQueryBuilder('c')
      .select(['c.id', 'c.serviceCode', 'c.status', 'c.createdAt', 'c.application', 'c.customerMessage']);
    if (ownerId) builder.andWhere('c."ownerId" = :ownerId', { ownerId });
    if (query.status)
      builder.andWhere('c.status = :status', { status: query.status });
    const needle = query.search?.trim();
    if (needle) {
      builder.andWhere(
        "strpos(lower(concat_ws(' ', c.application->>'fullName', c.application->>'phone')), lower(:needle)) > 0",
        { needle },
      );
    }
    if (query.documentCode) {
      builder.andWhere("(c.application->'documents') @> CAST(:documents AS jsonb)", {
        documents: JSON.stringify([query.documentCode]),
      });
    }
    if (query.from && query.toExclusive && Date.parse(query.from) >= Date.parse(query.toExclusive)) {
      throw new BadRequestException('La date de fin précède le début de la période.');
    }
    if (query.from) builder.andWhere('c."createdAt" >= :fromDate', { fromDate: query.from });
    if (query.toExclusive) builder.andWhere('c."createdAt" < :until', { until: query.toExclusive });
    if (query.cursor) {
      let cursor: { at: string; id: string };
      try {
        cursor = JSON.parse(Buffer.from(query.cursor, 'base64url').toString());
        if (
          !Number.isFinite(Date.parse(cursor.at)) ||
          !/^[0-9a-f-]{36}$/i.test(cursor.id)
        )
          throw new Error();
      } catch {
        throw new BadRequestException('Curseur invalide.');
      }
      builder.andWhere('(c."createdAt", c.id) < (:at, :id)', cursor);
    }
    const { entities: records, raw } = await builder
      .addSelect(`c.status = 'quoted' AND c.quote->'contract'->>'approvedAt' IS NOT NULL
        AND (c.quote->>'validUntil')::timestamptz > CURRENT_TIMESTAMP
        AND EXISTS (SELECT 1 FROM pro_service_offerings o WHERE o.code = c."serviceCode"
          AND o.availability = 'open' AND (c.quote->'intake' IS NOT NULL OR o.terms->>'version' = c.quote->'terms'->>'version'))`, 'pending_signature')
      .addSelect(`CASE WHEN c.quote->'intake' IS NOT NULL THEN CASE
        WHEN c.status = 'accepted' THEN 'ratified'
        WHEN c.status = 'quoted' THEN COALESCE(c.quote->'intake'->'appointment'->>'state', 'waiting')
        END END`, 'appointment_state')
      // JavaScript Date loses the last three digits of a PostgreSQL timestamp.
      .addSelect(`to_char(c."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`, 'cursor_at')
      .orderBy('c.createdAt', 'DESC')
      .addOrderBy('c.id', 'DESC')
      .take(21)
      .getRawAndEntities();
    const items = records
      .slice(0, 20)
      .map((item, index) => ({
        ...(raw[index]?.appointment_state && { appointmentState: item.status === 'quoted' &&
          !raw[index].pending_signature ? 'unavailable' : raw[index].appointment_state }),
        ...(raw[index]?.pending_signature && { awaitingSignatures: true }),
        id: item.id,
        serviceCode: item.serviceCode,
        status: item.status,
        createdAt: item.createdAt,
        fullName: item.application.fullName,
        phone: item.application.phone ?? '',
        documentCodes: Array.isArray(item.application.documents) ? item.application.documents : [],
        customerMessage: item.customerMessage,
      }));
    const last = records[19];
    return {
      items,
      nextCursor:
        records.length > 20
          ? Buffer.from(
              JSON.stringify({ at: raw[19]?.cursor_at ?? last.createdAt.toISOString(), id: last.id }),
            ).toString('base64url')
          : null,
    };
  }
  async requireCase(
    manager: EntityManager,
    id: string,
    ownerId?: string,
    lock = false,
  ) {
    const item = await manager.findOne(ProServiceCase, {
      where: { id, ...(ownerId ? { ownerId } : {}) },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!item) throw new NotFoundException('Dossier introuvable.');
    return item;
  }
  async detail(id: string, ownerId?: string) {
    const item = await this.requireCase(this.db.manager, id, ownerId);
    const [documents, ledger, events, offering, callback] = await Promise.all([
      this.db
        .getRepository(ProServiceDocument)
        .find({ where: { caseId: id }, order: { label: 'ASC' } }),
      this.db
        .getRepository(ProServiceLedger)
        .find({ where: { caseId: id }, order: { createdAt: 'ASC' } }),
      this.db
        .getRepository(ProServiceEvent)
        .find({
          where: { caseId: id },
          order: { createdAt: 'DESC' },
          take: 50,
          ...(ownerId ? { select: { id: true, action: true, createdAt: true } } : {}),
        }),
      this.db
        .getRepository(ProServiceOffering)
        .findOneBy({ code: item.serviceCode }),
      item.serviceCode === 'documents' ? callbackEvent(this.db.manager, id) : null,
    ]);
    const intake = item.quote?.intake;
    const quote = item.quote && {
      ...item.quote,
      ...(intake && { intake: { signedName: intake.signedName, signedAt: intake.signedAt,
        mention: intake.mention, appointment: intake.appointment } }),
      terms: ownerId && item.quote.terms ? {
        version: item.quote.terms.version,
        text: item.quote.terms.text,
      } : item.quote.terms,
    };
    const validOffer =
        item.ownerId !== null &&
        item.serviceCode === 'documents' &&
        item.status === 'quoted' &&
        Boolean(
          item.quote?.terms &&
          (item.quote.intake || offering?.terms?.version === item.quote.terms.version) &&
          offering?.availability === 'open',
        ) &&
        Date.parse(item.quote!.validUntil) > Date.now();
    const blockedByCommitment = validOffer && await hasOutstandingCase(this.db.manager, item.ownerId!, item.id);
    const eligible = validOffer && !blockedByCommitment;
    const cancelled = ownerId && item.serviceCode === 'documents' && item.status === 'cancelled'
      ? await this.currentDocumentCase(ownerId) : undefined;
    const otherId = cancelled?.request?.id;
    return {
      ...item,
      ...(callback && { callback: ownerId ? true : { reference: callback.id, source: callback.detail.kycId ? 'kyc' : 'upload' } }),
      ...(cancelled && { canCreateNew: !otherId && offering?.availability === 'open',
        ...(otherId && otherId !== id && { currentDocumentId: otherId }) }),
      canEdit: (!otherId || otherId === item.application.relatedDocumentCaseId) &&
        canEditDocumentCase(item, !!item.quote?.intake && offering?.availability === 'open' &&
        !!(await currentPublication(this.db.manager))?.enabled),
      editMode: documentCaseEditMode(item),
      quote,
      canAccept: eligible && !item.quote?.contract,
      ...(blockedByCommitment && intake && { blockedByCommitment: true }),
      ...(item.quote?.contract && { awaitingSignatures: eligible }),
      documents: documents.map((doc) =>
        ownerId
          ? {
              id: doc.id,
              code: doc.code,
              label: doc.label,
              status: doc.status,
              receipt: doc.receipt,
              returnReceipt: doc.returnReceipt,
              heldAt: doc.heldAt,
              returnedAt: doc.returnedAt,
            }
          : doc,
      ),
      ledger: ledger.map((entry) =>
        ownerId
          ? {
              id: entry.id,
              kind: entry.kind,
              amountMinor: entry.amountMinor,
              currency: entry.currency,
              createdAt: entry.createdAt,
            }
          : entry,
      ),
      events: events.filter(event => event.action !== callbackAction).map((event) =>
        ownerId
          ? { id: event.id, action: event.action, createdAt: event.createdAt }
          : event.action === 'contract_replaced'
            ? { ...event, detail: { previousVersion: event.detail.previousVersion } }
          : event.action === 'contract_signed'
            ? { ...event, detail: { digest: event.detail.digest, signedAt: event.detail.signedAt } }
            : event,
      ),
      finances: financialSummary(item.quote, ledger),
    };
  }
  audit(
    manager: EntityManager,
    caseId: string | null,
    actorId: string | null,
    action: string,
    detail: Record<string, unknown> = {},
  ) {
    return manager.save(
      ProServiceEvent,
      manager.create(ProServiceEvent, { caseId, actorId, action, detail }),
    );
  }
}
