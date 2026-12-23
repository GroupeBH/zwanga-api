import { ForbiddenException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { KycReviewService } from './kyc-review.service';
import {
  DiditReviewTransport,
  ReviewProviderError,
} from './didit-review.transport';
import {
  reviewSummary,
  reviewVersion,
  validateReviewDecision,
  decisionFingerprint,
} from './didit-review.policy';

const session = randomUUID(),
  userId = randomUUID(),
  adminId = randomUUID();
const payload = (status = 'In Review') => ({
  session_id: session,
  workflow_id: 'workflow-1',
  vendor_data: userId,
  status,
  id_verifications: [
    {
      first_name: 'Test',
      last_name: 'Person',
      status: 'In Review',
      document_number: 'SYNTHETIC',
      front_image: 'https://media.invalid/private?secret=hidden',
      matches: [{ user_id: 'unrelated-person' }],
      warnings: [
        {
          risk: 'NAME_MISMATCH',
          log_type: 'WARNING',
          short_description: 'Check names',
        },
      ],
    },
  ],
  liveness_checks: [{ status: 'Approved', score: 99 }],
  api_key: 'synthetic-do-not-expose',
});

describe('Didit arbitration policy', () => {
  it('ignores harmless polling timestamps but invalidates changed names, decisions or provider evidence', () => {
    const kyc = {
      id: 'k',
      status: 'pending',
      updatedAt: new Date(),
      user: { firstName: 'Test', lastName: 'Person' },
    };
    const summary = reviewSummary(payload(), session, userId);
    const version = reviewVersion(kyc, summary);
    expect(
      reviewVersion(
        Object.assign({}, kyc, { updatedAt: new Date(Date.now() + 1000) }),
        summary,
      ),
    ).toBe(version);
    expect(reviewVersion({ ...kyc, status: 'approved' }, summary)).not.toBe(
      version,
    );
    expect(
      reviewVersion(
        { ...kyc, user: { ...kyc.user, firstName: 'Changed' } },
        summary,
      ),
    ).not.toBe(version);
    expect(reviewVersion(kyc, { ...summary, status: 'Declined' })).not.toBe(
      version,
    );
  });
  it('returns only necessary review fields, not signed URLs, secrets or another identity', () => {
    const summary = reviewSummary(payload(), session, userId);
    expect(summary.documents[0]).toMatchObject({
      first_name: 'Test',
      duplicateCount: 1,
    });
    expect(summary.checks[1]).toMatchObject({ status: 'Approved', score: 99 });
    expect(summary.documents[0].warnings[0].code).toBe('NAME_MISMATCH');
    const json = JSON.stringify(summary);
    for (const forbidden of [
      'synthetic-do-not-expose',
      'media.invalid',
      'unrelated-person',
    ])
      expect(json).not.toContain(forbidden);
  });
  it.each([
    { vendor_data: 'someone-else' },
    { vendor_data: undefined },
    { session_id: 'other-session' },
    { session_kind: 'organization' },
  ])('rejects misbound sessions %j', (patch) => {
    expect(() =>
      reviewSummary({ ...payload(), ...patch }, session, userId),
    ).toThrow('SESSION_OWNER_MISMATCH');
  });
  it('requires explicit boolean, version, unique operation and justified approval/refusal', () => {
    const input = {
      operationId: randomUUID(),
      reviewVersion: 'a'.repeat(64),
      approved: true,
      reason: '  Identity reviewed  ',
    };
    expect(validateReviewDecision(input).reason).toBe('Identity reviewed');
    for (const patch of [
      { approved: 'false' },
      { reason: 'short' },
      { operationId: '../path' },
      { reviewVersion: '' },
    ]) {
      expect(() =>
        validateReviewDecision({ ...input, ...patch } as any),
      ).toThrow();
    }
  });
});

describe('Didit arbitration coordination', () => {
  const fixture = (enabled: unknown = 'true') => {
    const kyc = {
      id: randomUUID(),
      userId,
      diditSessionId: session,
      provider: 'didit',
      status: 'pending',
      updatedAt: new Date('2026-12-01'),
      user: { firstName: 'Test', lastName: 'Person' },
    };
    const version = reviewVersion(
      kyc,
      reviewSummary(payload(), session, userId),
    );
    const op: any = {
      id: randomUUID(),
      kycId: kyc.id,
      userId,
      adminId,
      sessionId: session,
      approved: true,
      reason: 'Document and selfie checked',
      reviewVersion: version,
      state: 'pending',
      attempts: 1,
      providerAttemptedAt: null,
    };
    const input = {
      operationId: op.id,
      approved: op.approved,
      reason: op.reason,
      reviewVersion: version,
    };
    op.fingerprint = decisionFingerprint(input, kyc.id, adminId);
    const repository = {
      document: jest.fn().mockResolvedValue(kyc),
      assertCurrent: jest.fn().mockResolvedValue(undefined),
      claim: jest.fn().mockResolvedValue(op),
      operation: jest.fn().mockResolvedValue(op),
      begin: jest.fn().mockResolvedValue(op),
      markProviderAttempt: jest.fn().mockResolvedValue(undefined),
      finish: jest.fn().mockImplementation(async () => {
        op.state = 'synced';
        kyc.status = op.approved ? 'approved' : 'rejected';
      }),
      defer: jest.fn().mockResolvedValue(undefined),
      retry: jest.fn().mockResolvedValue(undefined),
      due: jest.fn().mockResolvedValue([op.id]),
      history: jest.fn().mockResolvedValue([]),
      archive: jest.fn().mockResolvedValue(null),
      audit: jest.fn().mockResolvedValue(undefined),
    };
    const didit = {
      decision: jest.fn().mockResolvedValue(payload()),
      update: jest.fn().mockResolvedValue(undefined),
    };
    const evidence = { details: jest.fn() },
      media = { image: jest.fn() };
    const service = new KycReviewService(
      repository as any,
      didit as any,
      evidence as any,
      media as any,
      { get: (key: string) => key === 'DIDIT_ADMIN_REVIEW_ENABLED' ? enabled : key === 'DIDIT_WORKFLOW_ID' ? 'workflow-1' : '' } as any,
    );
    return { service, repository, didit, evidence, media, kyc, op, input };
  };
  it.each([null, 'false', '', 'TRUE', true, 'invalid'])(
    'keeps manual arbitration paused for %j without touching decisions or Didit',
    async (enabled) => {
      const f = fixture(enabled);
      for (const action of [
        () => f.service.decide(f.kyc.id, adminId, f.input),
        () => f.service.retry(f.kyc.id, f.op.id, adminId),
        () => f.service.process(f.op.id),
      ])
        await expect(action()).rejects.toMatchObject({
          status: 503,
          response: { code: 'DIDIT_ADMIN_REVIEW_PAUSED' },
        });
      await f.service.tick();
      for (const method of Object.values(f.repository)) expect(method).not.toHaveBeenCalled();
      expect(f.didit.decision).not.toHaveBeenCalled();
      expect(f.didit.update).not.toHaveBeenCalled();
      expect(f.op.state).toBe('pending');
    },
  );
  it('refuses a workflow change before a queued approval touches the provider', async () => {
    const f = fixture();
    f.didit.decision.mockResolvedValue({ ...payload(), workflow_id: 'other' });
    expect((await f.service.dossier(f.kyc.id, adminId)).canDecide).toBe(false);
    await f.service.process(f.op.id);
    expect(f.didit.update).not.toHaveBeenCalled();
    expect(f.repository.finish).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(f.op, 'DIDIT_WORKFLOW_MISMATCH', false);
  });
  it('keeps the dossier readable while manual arbitration is paused', async () => {
    const f = fixture('false');
    await f.service.dossier(f.kyc.id, adminId);
    expect(f.repository.audit).toHaveBeenCalledWith(f.kyc.id, adminId, 'read');
    expect(f.didit.update).not.toHaveBeenCalled();
  });
  it.each([true, false])(
    'confirms %s remotely before changing Zwanga',
    async (approved) => {
      const f = fixture();
      f.op.approved = approved;
      f.didit.decision
        .mockResolvedValueOnce(payload())
        .mockResolvedValueOnce(payload(approved ? 'Approved' : 'Declined'));
      await f.service.process(f.op.id);
      expect(f.didit.update).toHaveBeenCalledWith(
        session,
        f.op.id,
        approved,
        expect.stringContaining(f.op.reason),
      );
      expect(f.repository.finish).toHaveBeenCalledTimes(1);
      expect(
        f.repository.markProviderAttempt.mock.invocationCallOrder[0],
      ).toBeLessThan(f.didit.update.mock.invocationCallOrder[0]);
      expect(f.didit.update.mock.invocationCallOrder[0]).toBeLessThan(
        f.repository.finish.mock.invocationCallOrder[0],
      );
    },
  );
  it('does not approve locally when a successful PATCH is not confirmed by GET', async () => {
    const f = fixture();
    await f.service.process(f.op.id);
    expect(f.repository.finish).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(
      f.op,
      'DIDIT_DECISION_NOT_CONFIRMED',
      true,
    );
  });
  it('retains an uncertain timeout, then reconciles without a second write', async () => {
    const f = fixture();
    f.didit.update.mockRejectedValueOnce(
      new ReviewProviderError('DIDIT_OUTCOME_UNCERTAIN', true),
    );
    await f.service.process(f.op.id);
    expect(f.repository.finish).not.toHaveBeenCalled();
    f.op.providerAttemptedAt = new Date();
    f.didit.decision.mockResolvedValue(payload('Approved'));
    await f.service.process(f.op.id);
    expect(f.didit.update).toHaveBeenCalledTimes(1);
    expect(f.repository.finish).toHaveBeenCalledTimes(1);
  });
  it('blocks changed evidence before provider write', async () => {
    const f = fixture();
    f.didit.decision.mockResolvedValue({ ...payload(), status: 'Declined' });
    await f.service.process(f.op.id);
    expect(f.didit.update).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(
      f.op,
      'KYC_REVIEW_CHANGED',
      false,
    );
  });
  it('does not replay an uncertain write beyond the idempotency retention window', async () => {
    const f = fixture();
    f.op.providerAttemptedAt = new Date(Date.now() - 24 * 3600000);
    await f.service.process(f.op.id);
    expect(f.didit.update).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(
      f.op,
      'DIDIT_RECONCILIATION_REQUIRED',
      false,
    );
  });
  it('does not act for a revoked admin or replaced session', async () => {
    const f = fixture();
    f.repository.assertCurrent.mockRejectedValue(new ForbiddenException());
    await f.service.process(f.op.id);
    expect(f.didit.update).not.toHaveBeenCalled();
    expect(f.repository.defer).toHaveBeenCalledWith(
      f.op,
      expect.any(String),
      false,
    );
    f.repository.assertCurrent.mockResolvedValue(undefined);
    f.kyc.diditSessionId = randomUUID();
    await f.service.process(f.op.id);
    expect(f.repository.defer).toHaveBeenCalledWith(
      f.op,
      'KYC_SESSION_REPLACED',
      false,
    );
  });
  it('accepts only the identical decision for an existing operation identifier', async () => {
    const f = fixture();
    await expect(
      f.service.decide(f.kyc.id, adminId, { ...f.input, approved: false }),
    ).rejects.toThrow();
    expect(f.repository.claim).not.toHaveBeenCalled();
    f.repository.claim.mockResolvedValue(undefined);
    const result = await f.service.decide(f.kyc.id, adminId, f.input);
    expect(result.synchronization.state).toBe('pending');
    expect(f.repository.begin).not.toHaveBeenCalled();
  });
  it('blocks a stale client version before creating an intent', async () => {
    const f = fixture();
    f.repository.operation.mockResolvedValue(undefined);
    await expect(
      f.service.decide(f.kyc.id, adminId, {
        ...f.input,
        reviewVersion: 'b'.repeat(64),
      }),
    ).rejects.toThrow();
    expect(f.repository.begin).not.toHaveBeenCalled();
  });
  it('does not claim stale archives as fresh provider results', async () => {
    const f = fixture();
    f.repository.archive.mockResolvedValue({ id: 'archive', state: 'ready' });
    f.evidence.details.mockResolvedValue({ files: [], missing: [] });
    f.didit.decision.mockRejectedValue(new Error('provider unavailable'));
    const dossier = await f.service.dossier(f.kyc.id, adminId);
    expect(dossier).toMatchObject({
      fresh: false,
      canDecide: false,
      reviewVersion: null,
      archive: { id: 'archive' },
    });
    expect(f.repository.audit).toHaveBeenCalledWith(f.kyc.id, adminId, 'read');
  });
  it('redacts file transport failures and releases the concurrency slot', async () => {
    const f = fixture();
    f.didit.decision.mockRejectedValue(new Error('sensitive provider URL'));
    await expect(f.service.file(f.kyc.id, 0, adminId)).rejects.toThrow(
      'Pièce temporairement indisponible',
    );
    expect((f.service as any).activeFiles).toBe(0);
  });
});

describe('Didit status transport', () => {
  afterEach(() => jest.restoreAllMocks());
  it('uses the fixed provider endpoint, stable idempotency key and no provider email', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('{}'));
    const transport = new DiditReviewTransport(
      { get: () => 'synthetic' } as any,
      {} as any,
    );
    await transport.update(
      session,
      'operation',
      false,
      'Justified test refusal',
    );
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(
      `https://verification.didit.me/v3/session/${session}/update-status/`,
    );
    expect(options).toMatchObject({
      method: 'PATCH',
      redirect: 'error',
      headers: { 'Idempotency-Key': 'operation' },
    });
    expect(JSON.parse(options!.body as string)).toEqual({
      new_status: 'Declined',
      comment: 'Justified test refusal',
      send_email: false,
    });
  });
  it.each([401, 403, 429, 500])(
    'sanitizes HTTP %i without returning provider content',
    async (status) => {
      jest
        .spyOn(global, 'fetch')
        .mockResolvedValue(new Response('private provider body', { status }));
      const transport = new DiditReviewTransport(
        { get: () => 'synthetic' } as any,
        {} as any,
      );
      await expect(
        transport.update(session, 'operation', true, 'reviewed'),
      ).rejects.toMatchObject({
        retryable: status >= 429,
        code:
          status < 429
            ? 'DIDIT_WRITE_PERMISSION_REQUIRED'
            : 'DIDIT_DECISION_NOT_CONFIRMED',
      });
    },
  );
});
