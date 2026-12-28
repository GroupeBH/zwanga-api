import {
  BadRequestException, Body, Controller, Get, Header, NotFoundException, Param, ParseUUIDPipe, Post, Query,
  Request, ServiceUnavailableException, UploadedFile, UseInterceptors, ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { Type } from 'class-transformer';
import { IsDefined, IsIn, IsISO8601, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { Auth } from '../auth/decorators/auth.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { FileUploadService } from '../common/services/file-upload.service';
import { UserRole } from '../users/entities/user.entity';
import { KycDocument, KycProvider, KycStatus } from '../users/entities/kyc-document.entity';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ApplicationDto } from './pro-service.dto';
import { ProServiceStore } from './pro-service.store';
import { ProServiceEvent } from './pro-service.entities';
import { callbackEvent, callbackReplay, identityFor, validSource, type IdentitySource, type CallbackProof } from './document-callback';

class Revision {
  @IsUUID() id: string;
  @IsISO8601({ strict: true }) expectedUpdatedAt: string;
}
class CallbackDto {
  @IsUUID('4') submissionKey: string;
  @IsIn([true]) contactConsent: true;
  @IsIn(['kyc','upload','existing']) source: IdentitySource;
  @IsDefined() @ValidateNested() @Type(() => ApplicationDto) application: ApplicationDto;
  @IsOptional() @ValidateNested() @Type(() => Revision) revision?: Revision;
}

@Controller('pro-services')
@SensitiveThrottle(20, 60000)
export class DocumentCallbackController {
  constructor(private readonly store: ProServiceStore, private readonly files: FileUploadService,
    private readonly evidence: KycEvidenceService) {}

  @Get('mine/document-identity')
  @Auth() @Header('Cache-Control', 'no-store')
  async identity(@Request() req, @Query('caseId', new ParseUUIDPipe({ optional: true })) caseId?: string) {
    const { source } = await identityFor(this.store.db.manager, req.user.userId, caseId);
    return { source };
  }

  @Post('mine/document-callback')
  @Auth() @SensitiveThrottle(5, 60000)
  @UseInterceptors(FileInterceptor('identity', { limits: { files: 1, fileSize: 2 * 1024 * 1024, fields: 1, parts: 3, fieldSize: 32768 } }))
  async submit(@Request() req, @Body('data') data: string, @UploadedFile() file?: Express.Multer.File) {
    const owner: string = req.user.userId;
    let value: unknown;
    try { value = JSON.parse(data); } catch { throw new BadRequestException('Dossier illisible.'); }
    const dto: CallbackDto = await new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true })
      .transform(value, { type: 'body', metatype: CallbackDto });
    if (Array.isArray(dto.application) || Array.isArray(dto.revision) ||
        (dto.source === 'upload') !== !!file || (file && !file.buffer?.length))
      throw new BadRequestException('Joignez uniquement la pièce d’identité demandée.');
    const proof: CallbackProof = { source: dto.source, requestId: dto.submissionKey,
      fingerprint: createHash('sha256').update(data).update(file?.buffer ?? '').digest('hex') };
    const m = this.store.db.manager;
    const previous = await callbackReplay(m, owner, proof);
    if (previous) return previous;
    const identity = await identityFor(m, owner, dto.revision?.id);
    if (!validSource(dto.source, identity.source))
      throw new BadRequestException({ code: 'DOCUMENT_REQUEST_CHANGED', message: 'Rouvrez la demande pour actualiser votre identité.' });
    if (file) {
      const key = await this.files.saveFile({ ...file, originalname: 'identity.jpg' }, 'kyc');
      if (!key) throw new ServiceUnavailableException('Photo non enregistrée.');
      proof.fileKey = key;
    }
    try {
      const { application, contactConsent, revision, submissionKey } = dto;
      return revision
        ? await this.store.updateDocumentCase(revision.id, owner, { application, contactConsent,
          expectedUpdatedAt: revision.expectedUpdatedAt, mutationId: submissionKey }, proof)
        : await this.store.create({ application, contactConsent, submissionKey, serviceCode: 'documents' }, owner, proof);
    } finally {
      // A concurrent replay or a failed transaction can leave an unused upload.
      // Never discard the referenced image if the COMMIT acknowledgement was lost.
      if (proof.fileKey) {
        const saved = await m.findOneBy(ProServiceEvent, { id: proof.requestId }).catch(() => undefined);
        if (saved !== undefined && saved?.detail.fileKey !== proof.fileKey)
          await this.files.deleteFile(proof.fileKey).catch(() => undefined);
      }
    }
  }

  @Post('admin/cases/:id/identity/:kind')
  @Auth() @Roles(UserRole.ADMIN) @Header('Cache-Control', 'no-store')
  async identityFile(@Request() req, @Param('id', ParseUUIDPipe) id: string, @Param('kind') kind: string,
    @Body('reference', ParseUUIDPipe) reference: string) {
    const m = this.store.db.manager;
    const actor = req.user.userId;
    const item = await this.store.requireCase(m, id);
    const event = await callbackEvent(m, id);
    const unavailable = new NotFoundException('Image indisponible. Vérifiez l’original au rendez-vous.');
    if (!item.ownerId || item.serviceCode !== 'documents' || !event || event.id !== reference ||
      event.actorId !== item.ownerId || !['identity', 'portrait'].includes(kind)) throw unavailable;
    const portrait = kind === 'portrait';
    let key = portrait ? undefined : event.detail.fileKey;
    if (typeof event.detail.kycId === 'string') {
      const kyc = await m.findOne(KycDocument, { where: { userId: item.ownerId }, order: { createdAt: 'DESC', id: 'DESC' } });
      if (kyc?.id !== event.detail.kycId || kyc.status !== KycStatus.APPROVED) throw unavailable;
      if (kyc.provider === KycProvider.DIDIT || kyc.provider === KycProvider.AWS) {
        const archive = (await this.evidence.list(kyc.id)).find(a =>
          (['ready', 'partial'].includes(a.state) || ((a.capturedRevision ?? 0) > 0 && ['processing', 'pending'].includes(a.state))) &&
          (!a.expiresAt || new Date(a.expiresAt).getTime() > Date.now()));
        if (!archive) throw unavailable;
        const manifest = await this.evidence.details(kyc.id, archive.id, actor);
        const entry = manifest.files.find(f => f.kind === (portrait ? 'selfie' : 'document_front'));
        if (!entry) throw unavailable;
        const bytes = await this.evidence.file(kyc.id, archive.id, entry.index, actor);
        await this.store.audit(m, id, actor, 'document_viewed', { kind, reference });
        return { url: 'data:image/jpeg;base64,' + bytes.toString('base64') };
      }
      key = portrait ? kyc.selfieUrl : kyc.cniFrontUrl || kyc.cniFrontUrls?.[0];
    }
    if (typeof key !== 'string' || !/^(?:\/uploads\/)?kyc\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp)$/i.test(key)) throw unavailable;
    const url = await this.files.getPresignedUrlIfS3Key(key, true);
    if (!url || !(url.startsWith('https://') || url.startsWith('/uploads/kyc/'))) throw unavailable;
    await this.store.audit(m, id, actor, 'document_viewed', { kind, reference });
    return { url };
  }
}
