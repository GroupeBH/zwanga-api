import { ConflictException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { ProServiceCase, ProServiceOffering } from './pro-service.entities';
import type { ProServiceStore } from './pro-service.store';
import type { ServiceApplication } from './pro-service.types';
import type { UpdateDocumentCaseDto } from './pro-service.dto';

/** Called inside the existing account -> dossier lock transaction. No contract mutation. */
export async function createDocumentContinuation(
  store: ProServiceStore, manager: EntityManager, source: ProServiceCase,
  application: ServiceApplication, dto: UpdateDocumentCaseDto, addedDocuments: string[],
) {
  const draft = await manager.findOne(ProServiceCase, { where: { ownerId: source.ownerId!, serviceCode: 'documents',
    status: In(['submitted', 'reviewing', 'needs_info', 'quoted', 'rejected', 'cancelled']) }, order: { createdAt: 'DESC' } });
  if (draft) throw new ConflictException({ code: 'DOCUMENT_REQUEST_ALREADY_EXISTS', existingCaseId: draft.id,
    message: 'Une demande de documents attend déjà votre suivi. Complétez-la avant d’en ouvrir une autre.' });
  if (await manager.findOneBy(ProServiceCase, { submissionKey: dto.mutationId }))
    throw new ConflictException('Cette référence de modification a déjà été utilisée.');
  const offering = await manager.findOne(ProServiceOffering, { where: { code: 'documents' }, lock: { mode: 'pessimistic_read' } });
  if (offering?.availability !== 'open') throw new ConflictException('Ce service n’accepte pas de nouvelles demandes.');
  const renewal = source.status === 'completed';
  const child = await manager.save(ProServiceCase, manager.create(ProServiceCase, {
    ownerId: source.ownerId, serviceCode: 'documents', origin: 'mobile', submissionKey: dto.mutationId,
    status: 'submitted', application: {
      ...application, documents: renewal ? application.documents : addedDocuments,
      documentVehicleType: application.documentVehicleType ?? application.documentPack?.code,
      // A parent's pack/quote does not price its supplement or renewal.
      documentPack: undefined, documentPackEstimate: undefined, relatedDocumentCaseId: source.id,
    },
  }));
  await store.audit(manager, child.id, source.ownerId, 'submitted', {
    sourceCaseId: source.id, kind: renewal ? 'renewal' : 'supplement', contactConsent: true,
  });
  // Durable receipt on the source lets older clients retry the same update endpoint safely.
  await store.audit(manager, source.id, source.ownerId, 'application_updated', {
    mutationId: dto.mutationId, application, previousStatus: source.status,
    editMode: renewal ? 'renewal' : 'add_documents', addedDocuments,
    resultCaseId: child.id, invalidatedQuoteVersion: null, contactConsent: true,
  });
  return { id: child.id };
}
