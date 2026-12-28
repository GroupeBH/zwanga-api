import { ConflictException, NotFoundException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import { ProServiceCase, ProServiceEvent } from './pro-service.entities';

export type IdentitySource = 'kyc' | 'upload' | 'existing';
export type CallbackProof = {
  source: IdentitySource;
  requestId: string;
  fingerprint: string;
  fileKey?: string;
};

export const callbackAction = 'document_callback';

export function callbackEvent(m: EntityManager, caseId: string) {
  return m.findOne(ProServiceEvent, { where: { caseId, action: callbackAction },
    order: { createdAt: 'DESC', id: 'DESC' } });
}

export async function identityFor(m: EntityManager, owner: string, caseId?: string) {
  if (caseId) {
    const item = await m.findOneBy(ProServiceCase, { id: caseId, ownerId: owner, serviceCode: 'documents' });
    if (!item) throw new NotFoundException('Dossier introuvable.');
  }
  const kyc = await m.findOne(KycDocument, { where: { userId: owner }, select: { id: true, status: true },
    order: { createdAt: 'DESC', id: 'DESC' } });
  if (kyc?.status === KycStatus.APPROVED) return { source: 'kyc' as const, kycId: kyc.id };
  if (caseId) {
    const prior = await callbackEvent(m, caseId);
    if (prior?.actorId === owner && typeof prior.detail.fileKey === 'string')
      return { source: 'existing' as const, fileKey: prior.detail.fileKey };
  }
  return { source: 'upload' as const };
}

export async function callbackReplay(m: EntityManager, owner: string, proof: CallbackProof) {
  const event = await m.findOneBy(ProServiceEvent, { id: proof.requestId });
  if (!event) return;
  if (event.action !== callbackAction || event.actorId !== owner || !event.caseId ||
      event.detail.fingerprint !== proof.fingerprint)
    throw new ConflictException('Cette référence de demande a déjà été utilisée.');
  return { id: event.caseId };
}

export function validSource(requested: IdentitySource, available: IdentitySource) {
  return requested === available || (requested === 'upload' && available === 'existing');
}

// In the account-locked transaction. Only server-side references can become evidence.
export async function recordCallback(m: EntityManager, owner: string, caseId: string, proof: CallbackProof, sourceId?: string) {
  const resolved = await identityFor(m, owner, sourceId);
  if (!validSource(proof.source, resolved.source) || (proof.source === 'upload' && !proof.fileKey))
    throw new ConflictException({ code: 'DOCUMENT_REQUEST_CHANGED', message: 'Votre identité a changé. Rouvrez le dossier.' });
  const reference = resolved.source === 'kyc' ? { kycId: resolved.kycId } :
    { fileKey: proof.source === 'upload' ? proof.fileKey : resolved.fileKey };
  await m.insert(ProServiceEvent, { id: proof.requestId, caseId, actorId: owner, action: callbackAction,
    detail: { ...reference, fingerprint: proof.fingerprint, source: proof.source, contactConsent: true },
    createdAt: () => 'clock_timestamp()' });
}
