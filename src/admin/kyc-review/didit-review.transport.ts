import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiditArchiveTransport } from '../../users/kyc-evidence/didit-archive.transport';

export class ReviewProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
  ) {
    super(code);
  }
}
@Injectable()
export class DiditReviewTransport {
  constructor(
    private readonly config: ConfigService,
    private readonly read: DiditArchiveTransport,
  ) {}
  private key() {
    const key =
      this.config.get<string>('DIDIT_API_KEY') ||
      this.config.get<string>('DIDIT_KYC_API_KEY');
    if (!key)
      throw new ServiceUnavailableException(
        'Didit non configuré pour cet environnement.',
      );
    return key;
  }
  decision(sessionId: string) {
    return this.read.decision(sessionId, this.key());
  }
  async update(
    sessionId: string,
    id: string,
    approved: boolean,
    comment: string,
  ) {
    const key = this.key();
    let response: Response;
    try {
      response = await fetch(
        `https://verification.didit.me/v3/session/${encodeURIComponent(sessionId)}/update-status/`,
        {
          method: 'PATCH',
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
          headers: {
            'x-api-key': key,
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'Idempotency-Key': id,
          },
          body: JSON.stringify({
            new_status: approved ? 'Approved' : 'Declined',
            comment,
            send_email: false,
          }),
        },
      );
    } catch {
      throw new ReviewProviderError('DIDIT_OUTCOME_UNCERTAIN', true);
    }
    // A successful write is only an acknowledgement. Read the decision again
    // before changing local access; do not trust a client or the PATCH body.
    await response.body?.cancel();
    if (!response.ok)
      throw new ReviewProviderError(
        response.status === 401 || response.status === 403
          ? 'DIDIT_WRITE_PERMISSION_REQUIRED'
          : 'DIDIT_DECISION_NOT_CONFIRMED',
        response.status === 409 ||
          response.status === 429 ||
          response.status >= 500,
      );
  }
}
