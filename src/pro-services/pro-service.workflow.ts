import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import { hasOutstandingCase } from './pro-service-commitment';
import {
  ProServiceCase,
  ProServiceDocument,
  ProServiceEvent,
  ProServiceLedger,
  ProServiceOffering,
} from './pro-service.entities';
import {
  AcceptServiceQuoteDto,
  CaseStatusDto,
  LinkServiceOwnerDto,
  QuoteServiceDto,
} from './pro-service.dto';
import {
  assertAccepted,
  assertTransition,
  financialSummary,
  validateQuote,
} from './pro-service.policy';
import { ProServiceStore } from './pro-service.store';
import { validateDocumentQuoteDetails } from './document-quote.details';
import { checkContractOffer, contractDay, contractDigest, contractPreview } from './document-contract';
import { PreviewDocumentContractDto, VerifyDocumentSignaturesDto } from './document-contract.dto';

@Injectable()
export class ProServiceWorkflow {
  constructor(private readonly store: ProServiceStore) {}

  async quote(id: string, actorId: string, dto: QuoteServiceDto) {
    validateQuote(dto);
    return this.store.db.transaction(async (manager) => {
      const item = await this.store.requireCase(manager, id, undefined, true);
      if (
        !['submitted', 'reviewing', 'needs_info', 'quoted'].includes(
          item.status,
        ) ||
        item.quote?.intake || item.acceptedAt
      ) {
        throw new ConflictException(
          'Ce dossier ne peut plus recevoir un nouveau devis.',
        );
      }
      if (item.serviceCode !== 'documents')
        throw new ConflictException(
          'Ce service accepte seulement les demandes pour le moment.',
        );
      validateDocumentQuoteDetails(dto, item.application.documents);
      const offering = await manager.findOneByOrFail(ProServiceOffering, {
        code: item.serviceCode,
      });
      if (
        dto.retainedDocuments.some(
          (doc) => !offering.terms?.custodyCodes.includes(doc.code),
        )
      ) {
        throw new BadRequestException(
          'Chaque original doit être expressément autorisé par les conditions validées.',
        );
      }
      const next = {
        ...dto,
        version: (item.quote?.version ?? 0) + 1,
        terms: offering.terms,
      };
      if (offering.terms?.documentContract || dto.contractOffer) checkContractOffer(item, next, true);
      item.quote = next;
      item.status = 'quoted';
      await manager.save(item);
      await this.store.audit(manager, id, actorId, 'quoted', {
        quote: item.quote,
      });
      return { id };
    });
  }

  async legalGate(manager: EntityManager, item: ProServiceCase) {
    const offering = await manager.findOne(ProServiceOffering, {
      where: { code: item.serviceCode },
      lock: { mode: 'pessimistic_read' },
    });
    if (
      item.serviceCode !== 'documents' ||
      offering?.availability !== 'open' ||
      !item.quote?.terms ||
      (!item.quote.intake && (!offering.terms || (!item.acceptedAt && offering.terms.version !== item.quote.terms.version)))
    ) {
      throw new ConflictException(
        'Engagement bloqué : des conditions validées et un devis à jour sont obligatoires.',
      );
    }
  }

  async preview(id: string, ownerId: string, dto: PreviewDocumentContractDto) {
    const item = await this.store.requireCase(this.store.db.manager, id, ownerId);
    if (item.status !== 'quoted' || item.quote?.version !== dto.quoteVersion || item.quote.contract ||
        !item.quote.contractOffer || Date.parse(item.quote.validUntil) <= Date.now())
      throw new ConflictException('Ce projet a changé ou a expiré. Actualisez le dossier.');
    const offering = await this.store.db.manager.findOneBy(ProServiceOffering, { code: item.serviceCode });
    if (!offering?.terms?.documentContract || offering.availability !== 'open' ||
        offering.terms.version !== item.quote.terms?.version)
      throw new ConflictException('Le contrat a changé. Demandez un nouveau devis.');
    return contractPreview(item, dto.profile);
  }

  async verifySignatures(id: string, actorId: string, proof: VerifyDocumentSignaturesDto) {
    const item = await this.store.requireCase(this.store.db.manager, id);
    if (!item.ownerId) throw new ConflictException('Aucun titulaire rattaché.');
    return this.accept(id, item.ownerId, { quoteVersion: proof.quoteVersion, consent: true }, { actorId, proof });
  }

  async accept(id: string, ownerId: string, dto: AcceptServiceQuoteDto,
    verification?: { actorId: string; proof: VerifyDocumentSignaturesDto }) {
    return this.store.db.transaction(async (manager) => {
      // User lock serializes simultaneous acceptances of different cases by one account.
      await this.store.activeUser(manager, ownerId, true);
      const item = await this.store.requireCase(manager, id, ownerId, true);
      const signed = item.quote?.contract;
      const intake = item.quote?.intake;
      if (intake) {
        const appointment = intake.appointment, proof = verification?.proof;
        if (!proof || proof.piecesChecked !== true || !appointment || appointment.id !== proof.slotId ||
            appointment.state !== 'confirmed' || Date.parse(appointment.startsAt) > Date.now() ||
            proof.signedOn < contractDay(new Date(appointment.startsAt)))
          throw new ConflictException('Confirmez le rendez-vous, les originaux et les signatures à partir de l’heure prévue.');
      }
      const proof = verification?.proof;
      if (verification && (!signed || !item.quote?.contractOffer || !proof || proof.digest !== signed.digest ||
          contractDigest(signed.sections) !== signed.digest || proof.signaturesChecked !== true || proof.identityChecked !== true ||
          proof.archiveReference.trim().length < 6 || proof.signedOn < contractDay(new Date(signed.approvedAt)) ||
          proof.signedOn > contractDay(new Date()) || ownerId === verification.actorId))
        throw new ConflictException('Vérifiez le titulaire, les deux signatures, la date, la référence et la version imprimée.');
      if (item.acceptedAt && item.acceptedQuoteVersion === dto.quoteVersion) {
        if (signed && (proof ? proof.signedOn !== signed.verified?.signedOn : dto.agreement?.digest !== signed.digest))
          throw new ConflictException('Cette version est déjà signée.');
        if (proof) {
          const receipt = await manager.findOneBy(ProServiceEvent, { caseId: id, action: 'contract_verified' });
          if (receipt?.detail.archiveReference !== proof.archiveReference.trim())
            throw new ConflictException('La signature a déjà été enregistrée sous une autre référence.');
        }
        return { id };
      }
      if (
        !dto.consent ||
        item.status !== 'quoted' ||
        !item.quote ||
        item.quote.version !== dto.quoteVersion ||
        Date.parse(item.quote.validUntil) <= Date.now()
      )
        throw new ConflictException('Ce devis a changé ou a expiré.');
      await this.legalGate(manager, item);
      const identity = await manager.findOne(KycDocument, {
        where: { userId: ownerId },
        order: { createdAt: 'DESC' },
      });
      if (identity?.status !== KycStatus.APPROVED)
        throw new ConflictException(
          'Vérifiez votre identité avant d’accepter ce devis.',
        );
      const pending = await hasOutstandingCase(manager, ownerId, id);
      if (pending)
        throw new ConflictException(
          'Un dossier engagé ou un remboursement est encore en cours.',
        );
      if (item.quote.terms?.documentContract && !verification) {
        const agreement = dto.agreement;
        if (!agreement || agreement.informationConfirmed !== true || agreement.mandateReviewed !== true)
          throw new ConflictException('Relisez le contrat dans la dernière version de l’application et confirmez vos informations et le mandat.');
        const preview = contractPreview(item, agreement.profile);
        if (agreement.digest !== preview.digest || (signed && signed.digest !== preview.digest))
          throw new ConflictException('Le contrat a changé. Relisez la nouvelle version.');
        if (!signed) {
          const approvedAt = new Date().toISOString();
          item.quote.contract = { ...preview, approvedAt };
          await manager.save(item);
          await this.store.audit(manager, id, ownerId, 'contract_approved', {
            digest: preview.digest, approvedAt, quoteVersion: dto.quoteVersion,
            termsVersion: item.quote.terms.version, informationConfirmed: true, mandateReviewed: true,
          });
        }
        return { id };
      }
      if (verification && proof && signed) {
        signed.verified = { signedOn: proof.signedOn, verifiedAt: new Date().toISOString() };
        await this.store.audit(manager, id, verification.actorId, 'contract_verified', {
          ...signed.verified, digest: signed.digest, quoteVersion: dto.quoteVersion,
          ...(intake && { slotId: proof.slotId, piecesChecked: true }),
          archiveReference: proof.archiveReference.trim(), signaturesChecked: true, identityChecked: true,
        });
      } else if (item.quote.contractOffer || dto.agreement || verification) {
        throw new ConflictException('Ce dossier nécessite un contrat à jour.');
      }
      item.acceptedAt = new Date();
      item.acceptedQuoteVersion = dto.quoteVersion;
      item.status = 'accepted';
      await manager.save(item);
      for (const doc of item.quote.retainedDocuments) {
        await manager.save(
          ProServiceDocument,
          manager.create(ProServiceDocument, { caseId: id, ...doc }),
        );
      }
      await this.store.audit(manager, id, ownerId, 'accepted', {
        ...(signed && { contractDigest: signed.digest }),
        quoteVersion: dto.quoteVersion,
        termsVersion: item.quote.terms!.version,
        consent: true,
      });
      return { id };
    });
  }

  async status(id: string, actorId: string, dto: CaseStatusDto, owner = false) {
    return this.store.db.transaction(async (manager) => {
      const item = await this.store.requireCase(
        manager,
        id,
        owner ? actorId : undefined,
        true,
      );
      if (owner && dto.status !== 'cancelled')
        throw new BadRequestException('Seule l’annulation est disponible.');
      if (item.quote?.intake && item.status === 'quoted' && !['cancelled','rejected'].includes(dto.status))
        throw new ConflictException('Le contrat signé doit être entériné au rendez-vous.');
      assertTransition(item, dto.status);
      if (dto.status === 'processing') {
        assertAccepted(item);
        const entries = await manager.find(ProServiceLedger, {
          where: { caseId: id },
        });
        const totals = financialSummary(item.quote, entries);
        if (
          totals.depositPaidMinor !== item.quote!.depositMinor ||
          totals.fundedMinor !==
            item.quote!.totalMinor - item.quote!.depositMinor
        ) {
          throw new ConflictException(
            'Enregistrez les justificatifs de l’apport et du paiement au prestataire avant le traitement.',
          );
        }
      }
      const previous = item.status;
      item.status = dto.status;
      item.customerMessage = dto.message.trim();
      await manager.save(item);
      await this.store.audit(manager, id, actorId, 'status_changed', {
        previous,
        status: dto.status,
        message: item.customerMessage,
      });
      return { id };
    });
  }

  async linkOwner(id: string, actorId: string, dto: LinkServiceOwnerDto) {
    if (dto.evidence.trim().length < 10)
      throw new BadRequestException('Documentez la vérification du titulaire.');
    return this.store.db.transaction(async (manager) => {
      const user = await this.store.activeUser(manager, dto.ownerId, true);
      const item = await this.store.requireCase(manager, id, undefined, true);
      if (item.ownerId || item.acceptedAt || item.origin !== 'web')
        throw new ConflictException('Ce dossier est déjà rattaché.');
      if (!user.isPhoneVerified)
        throw new ConflictException('Le compte doit avoir un numéro vérifié.');
      if (item.serviceCode === 'documents') await this.store.assertNoDocumentCase(manager, user.id);
      item.ownerId = user.id;
      await manager.save(item);
      await this.store.audit(manager, id, actorId, 'owner_linked', {
        ownerId: user.id,
        evidence: dto.evidence.trim(),
      });
      return { id };
    });
  }
}
