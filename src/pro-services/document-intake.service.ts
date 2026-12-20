import { BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { EntityManager } from 'typeorm';
import { S3Service } from '../common/services/s3.service';
import { normalizeUploadedImage } from '../common/image-upload-policy';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import { ProServiceCase, ProServiceEvent, ProServiceOffering } from './pro-service.entities';
import { ProServiceStore } from './pro-service.store';
import { revisionSource, checkRevision, saveRevision, signedEvent } from './document-revision';
import { currentPublication, prepareIntake, publicationAction, publishPrices } from './document-intake';
import { IntakePreviewDto, IntakePublicationDto, SignedIntakeDto, SlotDto, SlotResponseDto } from './document-intake.dto';

type Attachment = { key: string; sha256: string; label: string };
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const canonical = (s: string) => s.normalize('NFC').trim().replace(/ +/g, ' ').toLocaleLowerCase('fr');
const receipt = (dto: SignedIntakeDto, files: Express.Multer.File[]) => hash(JSON.stringify([dto,
  files.map(file => hash(file.buffer))], (_key, v) => v && typeof v === 'object' && !Array.isArray(v) ?
    Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v));

@Injectable()
export class DocumentIntakeService {
  constructor(private readonly store: ProServiceStore, private readonly s3: S3Service) {}

  publish(actor: string, dto: IntakePublicationDto) {
    return this.store.db.transaction(async m => {
      await m.findOneOrFail(ProServiceOffering, { where: { code: 'documents' }, lock: { mode: 'pessimistic_write' } });
      const last = await currentPublication(m);
      if ((last?.version ?? '') !== dto.previousVersion || await m.getRepository(ProServiceEvent).createQueryBuilder('e')
          .where("e.action = :action AND e.detail->'publication'->>'version' = :version", { action: publicationAction, version: dto.version }).getExists())
        throw new ConflictException('Actualisez les conditions puis créez une version inédite.');
      const { config } = await this.store.documentPackConfig(m);
      const publication = publishPrices(config, dto, actor);
      // The offering lock serializes publications. Use wall clock after the lock, not transaction start time.
      await m.getRepository(ProServiceEvent).insert({ actorId: actor, caseId: null, action: publicationAction,
        detail: { publication }, createdAt: () => 'clock_timestamp()' });
      return { version: dto.version };
    });
  }

  private async prepare(m: EntityManager, owner: string, dto: IntakePreviewDto, lock = false) {
    const source = await revisionSource(this.store, m, owner, dto, lock);
    const service = await m.findOne(ProServiceOffering, { where: { code: 'documents' },
      ...(lock && { lock: { mode: 'pessimistic_read' as const } }) });
    if (service?.availability !== 'open') throw new ConflictException('Les demandes sont suspendues.');
    const kyc = await m.findOne(KycDocument, { where: { userId: owner }, order: { createdAt: 'DESC' } });
    if (kyc?.status !== KycStatus.APPROVED) throw new ConflictException('Faites vérifier votre identité avant de signer.');
    const prepared = prepareIntake(await currentPublication(m), owner, dto, new Date(), source);
    await checkRevision(m, owner, dto, source, prepared.application);
    return { ...prepared, source };
  }
  async preview(owner: string, dto: IntakePreviewDto) {
    const prepared = await this.prepare(this.store.db.manager, owner, dto);
    return { ...prepared.preview, requiredPieces: prepared.requiredPieces };
  }
  private check(dto: SignedIntakeDto, count: number, prepared: ReturnType<typeof prepareIntake>) {
    if (dto.digest !== prepared.preview.digest || dto.informationConfirmed !== true || dto.mandateReviewed !== true ||
        dto.mention !== 'Lu et approuvé' || canonical(dto.signedName) !== canonical(prepared.application.fullName))
      throw new ConflictException('Vérifiez le nom, la mention et la version du contrat avant de signer.');
    if (count !== prepared.requiredPieces.length || JSON.stringify(dto.labels) !== JSON.stringify(prepared.requiredPieces))
      throw new BadRequestException('Joignez chaque pièce requise dans l’ordre indiqué.');
  }

  async submit(owner: string, dto: SignedIntakeDto, files: Express.Multer.File[]) {
    if (!files?.length || files.length > 10 || files.some(f => !f.buffer?.length || f.buffer.length > 2 * 1024 * 1024))
      throw new BadRequestException('Ajoutez une photo par pièce requise, de 2 Mo maximum.');
    const fingerprint = receipt(dto, files);
    const replay = async (m: EntityManager) => {
      const item = await m.findOneBy(ProServiceCase, { submissionKey: dto.submissionKey });
      // A full revision keeps the original case and submission key. A separate durable
      // receipt is needed even after a subsequent revision replaces its snapshot.
      const change = await m.findOneBy(ProServiceEvent, { id: dto.submissionKey, action: 'contract_signed' });
      if (!item && !change) return;
      if (change && change.actorId === owner && change.detail.receipt === fingerprint && change.caseId)
        return { id: change.caseId };
      if (item?.ownerId === owner && (item.quote?.intake?.receipt === fingerprint ||
          (await signedEvent(m, item.id, dto.digest))?.detail.receipt === fingerprint))
        return { id: item.id };
      throw new ConflictException('Cette référence correspond à un autre envoi.');
    };
    const prior = await replay(this.store.db.manager);
    if (prior) return prior;
    const initial = await this.prepare(this.store.db.manager, owner, dto);
    this.check(dto, files.length, initial);
    const attachments: Attachment[] = [];
    let committed = false;
    try {
      // No SQL transaction while decoding or transferring private images.
      for (const file of files) {
        const image = await normalizeUploadedImage(file.buffer);
        const sha256 = hash(image.buffer);
        if (attachments.some(a => a.sha256 === sha256)) throw new BadRequestException('Deux pièces utilisent la même photo.');
        const key = await this.s3.uploadFile(image.buffer, 'pro', image.mimetype, image.originalname);
        attachments.push({ key, sha256, label: dto.labels[attachments.length] });
      }
      const result = await this.store.db.transaction(async m => {
        await this.store.activeUser(m, owner, true);
        const previous = await replay(m);
        if (previous) return { ...previous, created: false };
        const prepared = await this.prepare(m, owner, dto, true);
        this.check(dto, files.length, prepared);
        const { application, quote, preview } = prepared;
        const signedAt = new Date().toISOString();
        quote.contract = { ...preview, approvedAt: signedAt };
        quote.intake = { signedName: dto.signedName.trim(), mention: dto.mention, signedAt, receipt: fingerprint };
        const replacing = dto.revision?.mode === 'full' && prepared.source;
        const item = replacing ? await saveRevision(this.store, m, replacing, application, quote) :
          await m.save(m.create(ProServiceCase, { ownerId: owner, serviceCode: 'documents',
            submissionKey: dto.submissionKey, application, quote, origin: 'mobile', status: 'quoted' }));
        await this.store.audit(m, item.id, owner, replacing ? 'application_updated' : 'submitted', {
          origin: 'mobile', contactConsent: true, version: dto.version,
          ...(dto.revision && { sourceCaseId: dto.revision.id, editMode: dto.revision.mode }),
        });
        if (prepared.source && !replacing) await this.store.audit(m, prepared.source.id, owner, 'application_updated', {
          editMode: dto.revision!.mode, resultCaseId: item.id, addedDocuments: application.documents,
        });
        await m.insert(ProServiceEvent, {
          ...(replacing && { id: dto.submissionKey }), caseId: item.id, actorId: owner, action: 'contract_signed',
          detail: { digest: dto.digest, signedAt, attachments, informationConfirmed: true, mandateReviewed: true, receipt: fingerprint },
        });
        return { id: item.id, created: true };
      });
      committed = result.created;
      return { id: result.id };
    } finally {
      if (!committed && attachments.length) {
        // In case of a lost COMMIT response, preserve any referenced objects.
        const m = this.store.db.manager;
        const event = await (async () => {
          const id = dto.revision?.mode === 'full' ? dto.revision.id :
            (await m.findOneBy(ProServiceCase, { submissionKey: dto.submissionKey }))?.id;
          return id ? signedEvent(m, id, dto.digest) : null;
        })().catch(() => undefined);
        if (event !== undefined) {
          const kept = (event?.detail.attachments ?? []) as Attachment[];
          await Promise.allSettled(attachments.filter(a => !kept.some(k => k.key === a.key)).map(a => this.s3.deleteFile(a.key)));
        }
      }
    }
  }

  async attachment(id: string, actor: string, index: number, expectedDigest?: string) {
    const m = this.store.db.manager;
    const { quote } = await this.store.requireCase(m, id);
    const digest = quote?.contract?.digest;
    if (!digest || !quote?.intake) throw new NotFoundException('Pièce introuvable.');
    if ((expectedDigest || quote.version > 1) && expectedDigest !== digest)
      throw new ConflictException('Le contrat a changé. Actualisez le dossier.');
    const event = await signedEvent(m, id, digest);
    const file = (event?.detail.attachments as Attachment[] | undefined)?.[index];
    if (!file?.key?.startsWith('pro/')) throw new NotFoundException('Pièce introuvable.');
    const url = await this.s3.getPresignedUrl(file.key, 120);
    if (typeof url !== 'string' || !url.startsWith('https://')) throw new ServiceUnavailableException('Pièce inaccessible.');
    await this.store.audit(m, id, actor, 'document_viewed', { index, digest });
    return { url };
  }

  appointment(id: string, actor: string, dto: SlotDto | SlotResponseDto, asAdmin = false) {
    return this.store.db.transaction(async m => {
      const proposing = 'startsAt' in dto;
      if (proposing !== asAdmin) throw new BadRequestException('Action de rendez-vous invalide.');
      const item = await this.store.requireCase(m, id, proposing ? undefined : actor, true);
      const quote = item.quote, intake = quote?.intake, slot = intake?.appointment;
      if (!quote || !intake || item.status !== 'quoted' || item.acceptedAt || Date.parse(quote.validUntil) <= Date.now())
        throw new ConflictException('Contrat non disponible pour un rendez-vous.');
      if (proposing) {
        const date = Date.parse(dto.startsAt);
        if (actor === item.ownerId || quote.contract?.digest !== dto.digest || (slot?.id ?? '') !== dto.previousId ||
            (dto.previousState !== undefined && slot?.state !== dto.previousState) ||
            dto.address.trim().length < 5 || !Number.isFinite(date) || date <= Date.now() || date >= Date.parse(quote.validUntil))
          throw new ConflictException('Actualisez le dossier. Proposez un lieu et un horaire avant l’expiration.');
        intake.appointment = { id: randomUUID(), state: 'proposed', startsAt: new Date(date).toISOString(), address: dto.address.trim() };
      } else {
        if (!slot || slot.id !== dto.slotId) throw new ConflictException('Le créneau a changé.');
        if (slot.state === dto.answer) return { id };
        if (slot.state === 'reschedule' || (dto.answer === 'confirmed' && Date.parse(slot.startsAt) <= Date.now()))
          throw new ConflictException('Un nouveau créneau est nécessaire.');
        slot.state = dto.answer;
      }
      await m.save(item);
      await this.store.audit(m, id, actor, 'appointment_' + intake.appointment!.state, { slot: intake.appointment });
      return { id };
    });
  }
}
