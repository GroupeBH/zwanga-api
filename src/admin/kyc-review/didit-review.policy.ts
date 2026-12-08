import { createHash } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import {
  diditObject,
  ownedDecision,
  providerFingerprint,
} from '../../users/kyc-evidence/didit-archive.policy';

const text = (v: unknown, max = 500): string | null =>
  typeof v === 'string' ? v.slice(0, max) : null;
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.slice(0, 50).map(diditObject) : [];
const warnings = (v: unknown) =>
  list(v).map((w) => ({
    code: text(w.risk ?? w.code, 120),
    severity: text(w.log_type ?? w.severity, 40),
    message: text(
      w.long_description ?? w.short_description ?? w.description,
      1000,
    ),
  }));
const fields = (v: Record<string, unknown>, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, text(v[name])]));

// Deliberate admin read model: no credential, signed URL, raw JSON, or unrelated
// person's matched document is ever sent to the browser.
export function reviewSummary(
  payload: unknown,
  sessionId: string,
  userId: string,
) {
  const p = ownedDecision(payload, sessionId, userId);
  if (p.vendor_data !== userId) throw new Error('SESSION_OWNER_MISMATCH');
  const documents = list(p.id_verifications).map((d) => ({
    ...fields(d, [
      'node_id',
      'status',
      'document_type',
      'document_number',
      'first_name',
      'last_name',
      'full_name',
      'date_of_birth',
      'expiration_date',
      'date_of_issue',
      'nationality',
      'issuing_state_name',
    ]),
    warnings: warnings(d.warnings),
    duplicateCount: Array.isArray(d.matches) ? d.matches.length : 0,
  }));
  const checks = [
    'id_verifications',
    'liveness_checks',
    'face_matches',
    'aml_screenings',
    'ip_analyses',
    'phone_verifications',
    'email_verifications',
    'poa_verifications',
    'database_validations',
  ].flatMap((feature) =>
    list(p[feature]).map((c) => ({
      feature,
      nodeId: text(c.node_id),
      status: text(c.status),
      score:
        typeof (c.score ?? c.similarity_percentage) === 'number' &&
        Number.isFinite(c.score ?? c.similarity_percentage)
          ? (c.score ?? c.similarity_percentage)
          : null,
      warnings: warnings(c.warnings),
    })),
  );
  return {
    sessionId,
    status: text(p.status, 50),
    sessionNumber:
      typeof p.session_number === 'number' ? p.session_number : null,
    documents,
    checks,
    warnings: warnings(p.warnings),
    reviews: list(p.reviews)
      .slice(-20)
      .map((r) => ({
        status: text(r.new_status ?? r.status, 50),
        comment: text(r.comment, 1000),
        createdAt: text(r.created_at, 80),
      })),
  };
}

interface ReviewSnapshot {
  id: string;
  diditSessionId?: string | null;
  status?: string;
  reviewedBy?: string | null;
  reviewedAt?: Date | null;
  rejectionReason?: string | null;
  user?: { firstName: string; lastName: string };
}
export function localReviewVersion(kyc: ReviewSnapshot) {
  // Mobile polling refreshes updatedAt even when nothing in the evidence or
  // decision changes. Do not force an operator to race that harmless polling.
  return providerFingerprint({
    id: kyc.id,
    sessionId: kyc.diditSessionId ?? null,
    status: kyc.status ?? null,
    reviewedBy: kyc.reviewedBy ?? null,
    reviewedAt: kyc.reviewedAt ? new Date(kyc.reviewedAt).toISOString() : null,
    rejectionReason: kyc.rejectionReason ?? null,
    name: [kyc.user?.firstName, kyc.user?.lastName],
  });
}
export function reviewVersion(
  kyc: ReviewSnapshot,
  summary: ReturnType<typeof reviewSummary>,
) {
  return providerFingerprint({
    local: localReviewVersion(kyc),
    summary,
  });
}

export interface ReviewDecisionInput {
  operationId: string;
  reviewVersion: string;
  approved: boolean;
  reason: string;
}
export function validateReviewDecision(
  value: ReviewDecisionInput,
): ReviewDecisionInput {
  if (
    typeof value?.approved !== 'boolean' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value.operationId ?? '',
    ) ||
    !/^[a-f0-9]{64}$/.test(value.reviewVersion ?? '') ||
    typeof value.reason !== 'string' ||
    value.reason.trim().length < 10 ||
    value.reason.length > 1000
  ) {
    throw new BadRequestException(
      'Actualisez le dossier et renseignez une note de contrôle de 10 à 1000 caractères.',
    );
  }
  return { ...value, reason: value.reason.trim() };
}
export function providerReviewComment(op: {
  id: string;
  adminId: string;
  reason: string;
}) {
  return `[Zwanga ${op.id}; admin ${op.adminId}] ${op.reason}`;
}
export function decisionFingerprint(
  input: ReviewDecisionInput,
  kycId: string,
  adminId: string,
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        kycId,
        adminId,
        input.approved,
        input.reason,
        input.reviewVersion,
      ]),
    )
    .digest('hex');
}
