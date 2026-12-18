import { ConflictException } from '@nestjs/common';
import { EntityManager, In, Not } from 'typeorm';
import { documentCaseEditMode } from './document-case.policy';
import { ProServiceCase, ProServiceEvent } from './pro-service.entities';
import type { IntakePreviewDto } from './document-intake.dto';
import type { ProServiceStore } from './pro-service.store';
import type { ServiceApplication } from './pro-service.types';
import { hasOutstandingCase } from './pro-service-commitment';

export async function revisionSource(store: ProServiceStore, m: EntityManager, owner: string, dto: IntakePreviewDto, lock: boolean) {
  const revision = dto.revision;
  if (!revision) return undefined;
  const source = await store.requireCase(m, revision.id, owner, lock);
  if (source.serviceCode !== 'documents' || documentCaseEditMode(source) !== revision.mode ||
      source.updatedAt.getTime() !== Date.parse(revision.expectedUpdatedAt) ||
      (revision.mode === 'full' && (source.acceptedAt || source.acceptedQuoteVersion != null || source.quote?.contract?.verified)))
    throw new ConflictException({ code: 'DOCUMENT_REQUEST_CHANGED',
      message: 'Le dossier a changé. Rouvrez-le avant de signer votre modification.' });
  return source;
}

// Only the pending version may be replaced. An existing commitment always keeps its own ledger.
export async function checkRevision(m: EntityManager, owner: string, dto: IntakePreviewDto,
  source: ProServiceCase | undefined, application: ServiceApplication) {
  const mode = dto.revision?.mode;
  const linkedId = mode === 'full' ? source?.application.relatedDocumentCaseId : source?.id;
  if (linkedId) application.relatedDocumentCaseId = linkedId;
  const parent = mode === 'add_documents' ? source : mode === 'full' && linkedId ?
    await m.findOneBy(ProServiceCase, { id: linkedId, ownerId: owner }) : undefined;
  if (parent && (mode === 'add_documents' || parent.status !== 'completed')) {
    const original = parent.application;
    const vehicle = original.documentVehicleType ?? original.documentPack?.code;
    if (original.fullName !== application.fullName || original.phone !== application.phone ||
        (vehicle && vehicle !== application.documentVehicleType) ||
        (original.plate && original.plate.toUpperCase() !== application.plate?.toUpperCase()) ||
        (original.vehicleDescription && original.vehicleDescription !== application.vehicleDescription) ||
        application.documents.some(code => original.documents.includes(code)))
      throw new ConflictException('Ajoutez uniquement les nouveaux documents pour le même titulaire et le même véhicule.');
  }
  const excluded = [source?.id, parent?.id].filter((id): id is string => !!id);
  const pending = await m.findOne(ProServiceCase, { where: { ownerId: owner, serviceCode: 'documents',
    ...(excluded.length && { id: Not(In(excluded)) }), status: Not(In(['completed', 'cancelled', 'rejected'])) } });
  if (pending) throw new ConflictException({ code: 'DOCUMENT_REQUEST_ALREADY_EXISTS', existingCaseId: pending.id,
    message: 'Une autre demande est en attente. Consultez son suivi.' });
  // A supplement may be prepared while its parent is active. Ratification still checks all commitments.
  if (await hasOutstandingCase(m, owner, parent?.id))
    throw new ConflictException('Un dossier ou un remboursement est en cours. Consultez votre suivi.');
}

export async function saveRevision(store: ProServiceStore, m: EntityManager, source: ProServiceCase,
  application: ServiceApplication, quote: NonNullable<ProServiceCase['quote']>) {
  await store.audit(m, source.id, source.ownerId, 'contract_replaced', {
    previousVersion: source.quote?.version ?? null, application: source.application, quote: source.quote,
    customerMessage: source.customerMessage, status: source.status,
  });
  source.application = application;
  source.quote = quote;
  source.status = 'quoted';
  source.customerMessage = '';
  source.updatedAt = new Date(Math.max(Date.now(), source.updatedAt.getTime() + 1));
  return m.save(source);
}

export function signedEvent(m: EntityManager, caseId: string, digest: string) {
  return m.getRepository(ProServiceEvent).createQueryBuilder('e')
    .where('e."caseId" = :caseId AND e.action = :action', { caseId, action:'contract_signed' })
    .andWhere("e.detail->>'digest' = :digest", { digest }).getOne();
}
