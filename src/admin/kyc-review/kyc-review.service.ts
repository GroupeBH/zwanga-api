import {
  Injectable,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { matchesDiditWorkflow } from '../../users/didit-decision.policy';
import { KycReviewRepository, ReviewOperation } from './kyc-review.repository';
import {
  DiditReviewTransport,
  ReviewProviderError,
} from './didit-review.transport';
import {
  decisionFingerprint,
  providerReviewComment,
  reviewSummary,
  reviewVersion,
  ReviewDecisionInput,
  validateReviewDecision,
} from './didit-review.policy';
import { KycEvidenceService } from '../../users/kyc-evidence/kyc-evidence.service';
import { KycEvidenceTransport } from '../../users/kyc-evidence/kyc-evidence.transport';
import { extractEvidence } from '../../users/kyc-evidence/kyc-evidence.policy';
import { ownedDecision } from '../../users/kyc-evidence/didit-archive.policy';
import { normalizeUploadedImage } from '../../common/image-upload-policy';

const reviewable = [
  'In Review',
  'Approved',
  'Declined',
  'Kyc Expired',
  'Abandoned',
  'Resubmitted',
];
const publicOperation = (op: ReviewOperation) => ({
  id: op.id,
  state: op.state,
  approved: op.approved,
  errorCode: op.errorCode,
});

@Injectable()
export class KycReviewService {
  private activeFiles = 0;
  constructor(
    private readonly repository: KycReviewRepository,
    private readonly didit: DiditReviewTransport,
    private readonly evidence: KycEvidenceService,
    private readonly media: KycEvidenceTransport,
    private readonly config: ConfigService,
  ) {}
  private arbitrationEnabled() {
    return this.config.get<string>('DIDIT_ADMIN_REVIEW_ENABLED') === 'true';
  }
  private requireArbitration() {
    if (!this.arbitrationEnabled())
      throw new ServiceUnavailableException({
        code: 'DIDIT_ADMIN_REVIEW_PAUSED',
        message:
          'Arbitrage manuel Didit temporairement suspendu. La verification automatique reste disponible.',
      });
  }
  async dossier(kycId: string, adminId: string) {
    const kyc = await this.repository.document(kycId);
    await this.repository.audit(kycId, adminId, 'read');
    const history = await this.repository.history(kycId);
    let archive: {
      id: string;
      state: string;
      capturedAt?: string;
      unavailable?: boolean;
      files: { kind: string; index: number }[];
      attachments: { kind: string }[];
      missing?: string[];
    } | null = null;
    const stored = await this.repository.archive(kyc);
    if (stored) {
      try {
        const details = await this.evidence.details(kycId, stored.id, adminId);
        archive = {
          id: stored.id,
          state: stored.state,
          capturedAt: details.capturedAt,
          missing: details.missing,
          files: details.files.map(({ kind, index }) => ({ kind, index })),
          attachments: (details.attachments ?? []).map(({ kind }) => ({
            kind,
          })),
        };
      } catch {
        archive = {
          id: stored.id,
          state: stored.state,
          unavailable: true,
          files: [],
          attachments: [],
        };
      }
    }
    try {
      const payload = await this.didit.decision(kyc.diditSessionId!);
      const summary = reviewSummary(payload, kyc.diditSessionId!, kyc.userId);
      const media = extractEvidence(
        payload,
        kyc.diditSessionId!,
        kyc.userId,
      ).media;
      return {
        kycId,
        userId: kyc.userId,
        localStatus: kyc.status,
        account: { firstName: kyc.user.firstName, lastName: kyc.user.lastName },
        summary,
        reviewVersion: reviewVersion(kyc, summary),
        fresh: true,
        canDecide: this.arbitrationEnabled() && reviewable.includes(summary.status ?? '') &&
          matchesDiditWorkflow(this.config, payload, kyc.diditWorkflowId),
        archive,
        history,
        files: media.map((file, index) => ({ kind: file.kind, index })),
        fetchedAt: new Date().toISOString(),
      };
    } catch {
      // Archived evidence is useful, but must never masquerade as a fresh decision.
      return {
        kycId,
        userId: kyc.userId,
        localStatus: kyc.status,
        account: { firstName: kyc.user.firstName, lastName: kyc.user.lastName },
        summary: null,
        reviewVersion: null,
        fresh: false,
        canDecide: false,
        archive,
        history,
        files: [],
        errorCode: 'DIDIT_REVIEW_UNAVAILABLE',
      };
    }
  }
  async file(kycId: string, index: number, adminId: string) {
    if (!Number.isInteger(index) || index < 0 || index >= 12)
      throw new NotFoundException();
    if (this.activeFiles >= 2)
      throw new ServiceUnavailableException(
        'Lecture des preuves occupée. Réessayez.',
      );
    this.activeFiles++;
    try {
      const kyc = await this.repository.document(kycId);
      await this.repository.audit(kycId, adminId, 'file');
      const payload = await this.didit.decision(kyc.diditSessionId!);
      reviewSummary(payload, kyc.diditSessionId!, kyc.userId);
      const item = extractEvidence(payload, kyc.diditSessionId!, kyc.userId)
        .media[index];
      if (!item) throw new NotFoundException('Pièce non disponible.');
      const hosts = (this.config.get<string>('DIDIT_KYC_MEDIA_HOSTS') || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const normalized = await normalizeUploadedImage(
        await this.media.image(item.url, hosts),
      );
      const current = await this.repository.document(kycId);
      if (current.diditSessionId !== kyc.diditSessionId)
        throw new ConflictException('La session a changé.');
      return normalized.buffer;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ConflictException
      )
        throw error;
      throw new ServiceUnavailableException(
        'Pièce temporairement indisponible.',
      );
    } finally {
      this.activeFiles--;
    }
  }
  async decide(kycId: string, adminId: string, raw: ReviewDecisionInput) {
    this.requireArbitration();
    const input = validateReviewDecision(raw);
    let op = await this.repository.operation(input.operationId);
    if (op) {
      if (op.fingerprint !== decisionFingerprint(input, kycId, adminId))
        throw new ConflictException(
          'Opération déjà utilisée pour une autre décision.',
        );
    } else {
      const kyc = await this.repository.document(kycId);
      await this.repository.assertCurrent(kyc, adminId);
      const payload = await this.didit.decision(kyc.diditSessionId!);
      const summary = reviewSummary(
        payload,
        kyc.diditSessionId!,
        kyc.userId,
      );
      if (
        !matchesDiditWorkflow(this.config, payload, kyc.diditWorkflowId) ||
        !reviewable.includes(summary.status ?? '') ||
        reviewVersion(kyc, summary) !== input.reviewVersion
      )
        throw new ConflictException(
          'Le dossier a changé ou n’est pas prêt à être arbitré. Actualisez-le.',
        );
      op = await this.repository.begin(kyc, adminId, input);
    }
    await this.process(op.id);
    return this.result(kycId, op.id);
  }
  async retry(kycId: string, operationId: string, adminId: string) {
    this.requireArbitration();
    const op = await this.repository.operation(operationId);
    if (!op || op.kycId !== kycId)
      throw new NotFoundException('Décision introuvable.');
    await this.repository.assertCurrent(
      await this.repository.document(kycId),
      adminId,
    );
    await this.repository.retry(kycId, operationId);
    await this.process(operationId);
    return this.result(kycId, operationId);
  }
  private async result(kycId: string, operationId: string) {
    const kyc = await this.repository.document(kycId);
    const op = await this.repository.operation(operationId);
    if (!op) throw new NotFoundException();
    return {
      id: kyc.id,
      userId: kyc.userId,
      provider: kyc.provider,
      status: kyc.status,
      diditSessionStatus: kyc.diditSessionStatus,
      reviewedBy: kyc.reviewedBy,
      reviewedAt: kyc.reviewedAt,
      rejectionReason: kyc.rejectionReason,
      synchronization: publicOperation(op),
    };
  }
  async process(id: string) {
    this.requireArbitration();
    const op = await this.repository.claim(id);
    if (!op) return true;
    try {
      const kyc = await this.repository.document(op.kycId);
      await this.repository.assertCurrent(kyc, op.adminId);
      if (kyc.diditSessionId !== op.sessionId)
        throw new ReviewProviderError('KYC_SESSION_REPLACED', false);
      let payload = await this.didit.decision(op.sessionId);
      if (!matchesDiditWorkflow(this.config, payload, kyc.diditWorkflowId))
        throw new ReviewProviderError('DIDIT_WORKFLOW_MISMATCH', false);
      let summary = reviewSummary(payload, op.sessionId, op.userId);
      const desired = op.approved ? 'Approved' : 'Declined';
      if (summary.status !== desired || !op.providerAttemptedAt) {
        if (reviewVersion(kyc, summary) !== op.reviewVersion)
          throw new ReviewProviderError('KYC_REVIEW_CHANGED', false);
        // Never replay an uncertain write beyond Didit's 24-hour key lifetime.
        if (
          op.providerAttemptedAt &&
          Date.now() - new Date(op.providerAttemptedAt).getTime() > 23 * 3600000
        )
          throw new ReviewProviderError('DIDIT_RECONCILIATION_REQUIRED', false);
        await this.repository.markProviderAttempt(op);
        await this.didit.update(
          op.sessionId,
          op.id,
          op.approved,
          providerReviewComment(op),
        );
        payload = await this.didit.decision(op.sessionId);
        if (!matchesDiditWorkflow(this.config, payload, kyc.diditWorkflowId))
          throw new ReviewProviderError('DIDIT_WORKFLOW_MISMATCH', false);
        summary = reviewSummary(payload, op.sessionId, op.userId);
      }
      if (summary.status !== desired)
        throw new ReviewProviderError('DIDIT_DECISION_NOT_CONFIRMED', true);
      await this.repository.finish(
        op,
        ownedDecision(payload, op.sessionId, op.userId),
      );
      return true;
    } catch (error) {
      const providerError = error instanceof ReviewProviderError;
      await this.repository.defer(
        op,
        providerError ? error.code : 'DIDIT_SYNCHRONIZATION_PENDING',
        providerError
          ? error.retryable
          : !(
              error instanceof ConflictException ||
              error instanceof NotFoundException ||
              error instanceof ForbiddenException ||
              (error instanceof Error &&
                error.message === 'SESSION_OWNER_MISMATCH')
            ),
      );
      return false;
    }
  }
  async tick() {
    // Preserve pending decisions without claiming leases or contacting Didit.
    if (!this.arbitrationEnabled()) return;
    let failed = false;
    for (const id of await this.repository.due())
      if (!(await this.process(id))) failed = true;
    if (failed) throw new Error('KYC_REVIEW_SYNCHRONIZATION_DEFERRED');
  }
}
