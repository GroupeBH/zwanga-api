import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { createHmac, timingSafeEqual } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import {
  CreateDiditKycSessionDto,
  SyncDiditKycSessionDto,
} from './dto/user.dto';
import {
  KycDocument,
  KycProvider,
  KycStatus,
} from './entities/kyc-document.entity';
import { User, UserStatus } from './entities/user.entity';
import { normalizeLegalName } from './legal-identity.util';
import { configuredDiditWorkflow, matchesDiditWorkflow, requiresIdentityReview } from './didit-decision.policy';
import { activateRequestedDriver } from './driver-activation';
import { LATEST_IDENTITY_ORDER } from './profile-state';
import { KycEvidenceRepository } from './kyc-evidence/kyc-evidence.repository';
import { assertDiditSessionUsable } from './didit-workflow-guard';
import { diditLaunchMode, diditSessionLaunch } from './didit-session-launch';

type DiditHttpMethod = 'GET' | 'POST';
type DiditPayload = Record<string, unknown>;

type DiditSessionResponse = {
  id?: string | null;
  session_id?: string | null;
  sessionId?: string | null;
  verification_session_id?: string | null;
  session_number?: number | null;
  sessionNumber?: number | null;
  session_token?: string | null;
  sessionToken?: string | null;
  url?: string | null;
  verification_url?: string | null;
  status?: string | null;
  vendor_data?: string | null;
  vendorData?: string | null;
  workflow_id?: string | null;
  workflowId?: string | null;
  decision?: unknown;
  data?: unknown;
  expires_at?: string | null;
  expiresAt?: string | null;
};

type DiditKycSessionResult = {
  launchMode: 'native' | 'hosted';
  sessionId: string;
  session_id: string;
  sessionNumber: number | null;
  session_number: number | null;
  sessionToken: string | null;
  session_token: string | null;
  url: string;
  verification_url: string;
  status: string | null;
  vendorData: string | null;
  vendor_data: string | null;
  workflowId: string | null;
  workflow_id: string | null;
  expiresAt: string | null;
  expires_at: string | null;
};

type DiditWebhookHandlingResult = {
  received: true;
  ignored?: boolean;
  reason?: string;
  userId?: string;
  kycId?: string;
  status?: KycStatus;
};

type DiditWebhookSignatureVerification = {
  method: 'v2' | 'simple' | 'bypassed';
};

const DIDIT_API_ORIGIN = 'https://verification.didit.me';
const DIDIT_SIGNATURE_TOLERANCE_SECONDS = 300;

@Injectable()
export class DiditKycService {
  private readonly logger = new Logger(DiditKycService.name);

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(KycDocument)
    private readonly kycDocumentRepository: Repository<KycDocument>,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
    @Optional() private readonly evidence?: KycEvidenceRepository,
  ) {}

  async createSession(
    userId: string,
    dto: CreateDiditKycSessionDto,
  ): Promise<DiditKycSessionResult> {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException({
        error: 'Utilisateur introuvable',
        code: 'USER_NOT_FOUND',
        message: "Votre compte utilisateur n'existe pas ou plus.",
      });
    }

    const existingKyc = await this.findLatestUserKyc(userId);

    if (existingKyc?.status === KycStatus.APPROVED) {
      throw new ConflictException({
        error: 'Identité déjà vérifiée',
        code: 'KYC_ALREADY_APPROVED',
        message:
          'Votre identité est déjà vérifiée. Contactez le support si une nouvelle vérification est nécessaire.',
      });
    }

    // An existing approval needs neither provider configuration nor a new SDK.
    // Only new verifications are gated by the explicit AWS cutover.
    if (this.configService.get<string>('KYC_PROVIDER') === 'aws') {
      throw new BadRequestException({
        code: 'KYC_APP_UPDATE_REQUIRED',
        message: 'La vérification d’identité a changé. Mettez à jour Zwanga pour vérifier votre identité avec le nouveau parcours sécurisé.',
      });
    }
    const config = this.getRequiredDiditApiConfig();

    if (existingKyc?.provider === KycProvider.AWS && existingKyc.status === KycStatus.PENDING) {
      throw new ConflictException('Une vérification AWS est déjà en cours. Reprenez ce parcours.');
    }

    const launchMode = diditLaunchMode(this.configService.get('DIDIT_KYC_LAUNCH_MODE'));
    // Preserve the existing integration: the session API decides whether the
    // configured workflow can create a session. A Management API publication
    // check must not add a new blocking dependency or replace the configured ID.
    const payload = this.buildCreateSessionPayload(
      user,
      dto,
      config.workflowId,
    );
    const diditSession = await this.diditRequest<DiditSessionResponse>(
      'POST',
      '/v3/session/',
      config.apiKey,
      payload,
      config.baseUrl,
    );

    const sessionId = this.extractSessionId(diditSession);
    const verificationUrl = this.extractSessionUrl(diditSession);
    const sessionToken = this.asNullableString(
      diditSession.sessionToken ?? diditSession.session_token,
    );

    if (!sessionId || (!verificationUrl && !sessionToken)) {
      this.logger.error(
        `Didit session creation returned an incomplete payload for user ${userId}`,
      );
      throw new BadGatewayException({
        error: 'Réponse KYC invalide',
        code: 'KYC_PROVIDER_INVALID_RESPONSE',
        message:
          "Le service de vérification d'identité a retourné une réponse incomplète. Réessayez dans quelques instants.",
      });
    }

    const expiresAt = assertDiditSessionUsable(
      this.asNullableString(diditSession.status), diditSession.expires_at ?? diditSession.expiresAt,
    );
    const launch = diditSessionLaunch(launchMode, sessionToken, verificationUrl);
    await this.applyDiditState({
      userId,
      existingKyc,
      sessionId,
      payload: diditSession,
      source: 'session_created',
    });

    return {
      sessionId,
      session_id: sessionId,
      sessionNumber: this.extractSessionNumber(diditSession),
      session_number: this.extractSessionNumber(diditSession),
      sessionToken: launch.sessionToken,
      launchMode,
      session_token: launch.sessionToken,
      url: launch.url,
      verification_url: launch.url,
      status: this.asNullableString(diditSession.status),
      vendorData: this.extractVendorData(diditSession) ?? userId,
      vendor_data: this.extractVendorData(diditSession) ?? userId,
      workflowId: this.extractWorkflowId(diditSession) ?? config.workflowId,
      workflow_id: this.extractWorkflowId(diditSession) ?? config.workflowId,
      expiresAt,
      expires_at: expiresAt,
    };
  }

  async syncSession(
    userId: string,
    dto: SyncDiditKycSessionDto,
  ): Promise<KycDocument | null> {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException({
        error: 'Utilisateur introuvable',
        code: 'USER_NOT_FOUND',
        message: "Votre compte utilisateur n'existe pas ou plus.",
      });
    }

    const sessionId = this.asNullableString(dto.sessionId);
    let existingKyc = sessionId
      ? await this.findKycForSessionAndUser(sessionId, userId)
      : await this.findLatestUserKyc(userId);
    const effectiveSessionId = sessionId ?? existingKyc?.diditSessionId ?? null;

    if (!effectiveSessionId) {
      return existingKyc ?? null;
    }

    const config = this.getOptionalDiditApiConfig();

    if (!config) {
      this.logger.warn(
        `Didit sync requested for user ${userId}, but Didit API is not configured. Keeping the local KYC status unchanged.`,
      );
      return existingKyc ?? null;
    }

    const observedAt = new Date();
    const diditSession = await this.retrieveSessionDecision(
      effectiveSessionId,
      config.apiKey,
      config.baseUrl,
    );

    const diditVendorData = this.extractVendorData(diditSession);
    if (sessionId && !existingKyc && diditVendorData !== userId) {
      throw new ForbiddenException(
        "Cette session Didit n'est pas rattachée à votre compte Zwanga.",
      );
    }

    if (!existingKyc) {
      existingKyc = await this.findLatestUserKyc(userId);
    }

    return this.applyDiditState({
      userId,
      existingKyc,
      sessionId: effectiveSessionId,
      payload: diditSession,
      source: 'sync',
      observedAt,
    });
  }

  async handleWebhook(
    headers: Record<string, string | string[] | undefined>,
    payload: DiditPayload,
  ): Promise<DiditWebhookHandlingResult> {
    const signatureVerification = this.verifyWebhookSignature(headers, payload);

    const eventPayload = this.unwrapDiditPayload(payload);
    const sessionId = this.extractSessionId(eventPayload);
    const vendorData =
      signatureVerification.method === 'simple'
        ? null
        : this.extractVendorData(eventPayload);

    if (!sessionId && !vendorData) {
      this.logger.warn(
        'Didit webhook ignored because it does not contain session_id or vendor_data',
      );
      return {
        received: true,
        ignored: true,
        reason: 'missing_session_and_vendor_data',
      };
    }

    const existingKyc = sessionId
      ? await this.kycDocumentRepository.findOne({
          where: { diditSessionId: sessionId },
        })
      : null;

    if (signatureVerification.method === 'simple' && !existingKyc) {
      this.logger.warn(
        `Didit webhook ignored because X-Signature-Simple was used and session ${sessionId} is not mapped locally`,
      );
      return {
        received: true,
        ignored: true,
        reason: 'simple_signature_without_local_session',
      };
    }

    const userId = existingKyc?.userId ?? vendorData;

    if (!userId) {
      return {
        received: true,
        ignored: true,
        reason: 'missing_user_id',
      };
    }

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      this.logger.warn(
        `Didit webhook ignored because user ${userId} does not exist`,
      );
      return {
        received: true,
        ignored: true,
        reason: 'unknown_user',
      };
    }

    let diditSession = eventPayload;
    let observedAt: Date | undefined;
    const config = this.getOptionalDiditApiConfig();

    // Simple signs only four envelope fields, not the identity evidence or
    // vendor_data. Require a fresh server decision instead of storing unsigned
    // fields when the provider is unavailable; a non-2xx response permits retry.
    if (signatureVerification.method === 'simple' && !config) {
      throw new ServiceUnavailableException({
        code: 'KYC_PROVIDER_NOT_CONFIGURED',
        message: 'La décision KYC doit être confirmée auprès du fournisseur.',
      });
    }

    if (sessionId && config) {
      try {
        const readStartedAt = new Date();
        diditSession = await this.retrieveSessionDecision(
          sessionId,
          config.apiKey,
          config.baseUrl,
        );
        observedAt = readStartedAt;
      } catch (error) {
        if (signatureVerification.method === 'simple') throw error;
        this.logger.warn(
          `Didit webhook could not refresh session ${sessionId}; applying signed webhook payload. ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const savedKyc = await this.applyDiditState({
      userId: user.id,
      existingKyc,
      sessionId,
      payload: diditSession,
      source: 'webhook',
      observedAt,
    });

    return {
      received: true,
      userId: user.id,
      kycId: savedKyc.id,
      status: savedKyc.status,
    };
  }

  private buildCreateSessionPayload(
    user: User,
    dto: CreateDiditKycSessionDto,
    workflowId: string,
  ): DiditPayload {
    const language = dto.language?.trim() || 'fr';
    const callbackUrl = dto.callbackUrl?.trim();
    const payload: DiditPayload = {
      workflow_id: workflowId,
      vendor_data: user.id,
      language,
      metadata: {
        source: dto.source?.trim() || 'zwanga-app',
        zwangaUserId: user.id,
        requestedAt: new Date().toISOString(),
      },
    };

    if (callbackUrl) {
      payload.callback = callbackUrl;
      payload.callback_url = callbackUrl;
      payload.redirect_url = callbackUrl;
    }

    const expectedDetails: Record<string, string> = {};
    const firstName = normalizeLegalName(user.firstName);
    const lastName = normalizeLegalName(user.lastName);
    if (firstName) {
      expectedDetails.first_name = firstName;
    }
    if (lastName) {
      expectedDetails.last_name = lastName;
    }
    if (Object.keys(expectedDetails).length > 0) {
      payload.expected_details = expectedDetails;
    }

    const contactDetails: Record<string, string> = {};
    if (user.phone) {
      contactDetails.phone = user.phone;
    }
    if (user.email) {
      contactDetails.email = user.email;
    }
    if (Object.keys(contactDetails).length > 0) {
      payload.contact_details = contactDetails;
    }

    return payload;
  }

  private async retrieveSessionDecision(
    sessionId: string,
    apiKey: string,
    baseUrl: string,
  ): Promise<DiditSessionResponse> {
    return this.diditRequest<DiditSessionResponse>(
      'GET',
      `/v3/session/${encodeURIComponent(sessionId)}/decision/`,
      apiKey,
      undefined,
      baseUrl,
    );
  }

  private async diditRequest<T>(
    method: DiditHttpMethod,
    path: string,
    apiKey: string,
    payload: DiditPayload | undefined,
    baseUrl: string,
  ): Promise<T> {
    const normalizedBaseUrl = baseUrl.replace(/\/+$/, '');
    let response: Response;
    let responseText: string;

    try {
      response = await fetch(`${normalizedBaseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(20_000),
      });
      responseText = await response.text();
    } catch (error) {
      const isTimeout =
        error instanceof Error &&
        (error.name === 'TimeoutError' ||
          error.name === 'AbortError' ||
          ('code' in error &&
            ['ETIMEDOUT', 'ESOCKETTIMEDOUT'].includes(
              String((error as Error & { code?: string }).code),
            )));

      this.logger.error(
        `Didit API ${method} ${path} could not be reached: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      if (isTimeout) {
        throw new GatewayTimeoutException({
          error: 'Délai KYC dépassé',
          code: 'KYC_PROVIDER_TIMEOUT',
          message:
            "Le service de vérification d'identité n'a pas répondu à temps. Vérifiez votre connexion puis réessayez.",
        });
      }

      throw new ServiceUnavailableException({
        error: 'Service KYC indisponible',
        code: 'KYC_PROVIDER_UNAVAILABLE',
        message:
          "Le service de vérification d'identité est temporairement indisponible. Réessayez dans quelques instants.",
      });
    }
    let responsePayload: unknown = null;

    if (responseText) {
      try {
        responsePayload = JSON.parse(responseText);
      } catch {
        responsePayload = { message: responseText };
      }
    }

    if (!response.ok) {
      const message = this.extractErrorMessage(responsePayload);
      this.logger.error(
        `Didit API ${method} ${path} failed with HTTP ${response.status}: ${message}`,
      );

      if (response.status === 401 || response.status === 403) {
        throw new ServiceUnavailableException({
          error: 'Configuration KYC refusée',
          code: 'KYC_PROVIDER_AUTHENTICATION_FAILED',
          message:
            "Le service de vérification d'identité est temporairement indisponible en raison d'un problème de configuration. Contactez le support si le problème persiste.",
        });
      }

      if (response.status === 429 || response.status >= 500) {
        throw new ServiceUnavailableException({
          error: 'Service KYC indisponible',
          code: 'KYC_PROVIDER_UNAVAILABLE',
          message:
            "Le service de vérification d'identité est temporairement indisponible ou saturé. Réessayez plus tard.",
        });
      }

      throw new BadRequestException({
        error: 'Demande KYC refusée',
        code: 'KYC_PROVIDER_REJECTED_REQUEST',
        message:
          message ||
          "Le service de vérification d'identité n'a pas accepté la demande. Vérifiez les informations fournies puis réessayez.",
      });
    }

    return this.unwrapDiditPayload(responsePayload as DiditPayload) as T;
  }

  private async applyDiditState(input: {
    userId: string;
    existingKyc?: KycDocument | null;
    sessionId?: string | null;
    payload: DiditSessionResponse | DiditPayload;
    source: 'session_created' | 'sync' | 'webhook';
    observedAt?: Date;
  }): Promise<KycDocument> {
    const diditPayload = this.unwrapDiditPayload(input.payload as DiditPayload);
    const sessionId = input.sessionId ?? this.extractSessionId(diditPayload);
    const diditVendorData = this.extractVendorData(diditPayload);
    const statusText =
      this.asNullableString(diditPayload.status) ??
      (input.source === 'session_created' ? 'Not Started' : null);
    // A client callback is only a sync hint, never an identity decision.
    // Fail before any write so an incomplete provider response preserves the
    // previous approval/rejection and cannot activate a user or grant benefits.
    if (!statusText) {
      throw new BadGatewayException({
        error: 'Réponse KYC invalide',
        code: 'KYC_PROVIDER_INVALID_RESPONSE',
        message:
          "Le service de vérification d'identité a retourné une décision incomplète. Votre statut est inchangé. Réessayez dans quelques instants.",
      });
    }
    let mappedStatus = this.mapDiditStatus(statusText);
    const now = new Date();

    if (diditVendorData && diditVendorData !== input.userId) {
      throw new ForbiddenException(
        "Cette session Didit n'est pas rattachee a votre compte Zwanga.",
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const userRepository = manager.getRepository(User);
      const kycRepository = manager.getRepository(KycDocument);

      const user = await userRepository.findOne({
        where: { id: input.userId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!user) {
        throw new NotFoundException('Utilisateur non trouve');
      }

      const latest = await kycRepository.findOne({
        where: { userId: input.userId },
        order: LATEST_IDENTITY_ORDER,
        lock: { mode: 'pessimistic_write' },
      });
      const creating = input.source === 'session_created';
      if (creating && latest?.status === KycStatus.APPROVED) {
        throw new ConflictException({ code: 'KYC_ALREADY_APPROVED', message: 'Votre identité est déjà vérifiée.' });
      }
      if (
        !creating && latest &&
        (latest.provider !== KycProvider.DIDIT ||
          !sessionId || latest.diditSessionId !== sessionId ||
          (input.existingKyc?.id && input.existingKyc.id !== latest.id))
      ) return latest;
      if (latest?.provider === KycProvider.AWS && latest.status !== KycStatus.REJECTED)
        throw new ConflictException('Une vérification AWS est déjà en cours ou approuvée.');

      const returnedSessionId = this.extractSessionId(diditPayload);
      if (!sessionId || (returnedSessionId && returnedSessionId !== sessionId)) {
        throw new BadGatewayException('Session de vérification incohérente.');
      }
      // Two calls to the provider can return out of order while reusing the
      // same KYC row. Its id alone does not identify the session we started from.
      const snapshotChanged =
        input.existingKyc !== undefined &&
        (latest?.id !== input.existingKyc?.id ||
          latest?.diditSessionId !== input.existingKyc?.diditSessionId);
      if (
        (!latest && input.existingKyc) ||
        (creating && snapshotChanged) ||
        (creating && latest && latest.provider !== KycProvider.DIDIT && latest.status !== KycStatus.REJECTED)
      ) {
        throw new ConflictException('Le dossier de vérification a changé.');
      }

      // Reuse the locked row. A different session must not already belong to
      // another user or to a superseded dossier.
      const boundSession = latest?.diditSessionId === sessionId
        ? latest
        : await kycRepository.findOne({
            where: { diditSessionId: sessionId },
            lock: { mode: 'pessimistic_write' },
          });
      if (latest && boundSession && boundSession.id !== latest.id) {
        throw new ConflictException('Session de vérification déjà rattachée à un autre dossier.');
      }
      let kycDocument = latest ?? boundSession;

      if (kycDocument && kycDocument.userId !== input.userId) {
        throw new ForbiddenException(
          'Cette session KYC Didit appartient a un autre utilisateur.',
        );
      }

      if (!kycDocument || kycDocument.provider !== KycProvider.DIDIT) {
        kycDocument = kycRepository.create({
          userId: input.userId,
          user,
          status: KycStatus.PENDING,
          provider: KycProvider.DIDIT,
        });
      }

      // Do not let a read begun before an admin decision (or an unrefreshed
      // signed event) undo that decision. Fresh provider changes, including AML
      // re-review, remain authoritative and are not permanently pinned locally.
      if (input.source !== 'session_created' && kycDocument.reviewedBy && kycDocument.status !== mappedStatus) {
        if (!input.observedAt) throw new ServiceUnavailableException('La nouvelle décision Didit doit être relue avant de remplacer un arbitrage admin.');
        const lastDecisionWrite = Math.max(kycDocument.reviewedAt?.getTime() ?? 0, kycDocument.updatedAt?.getTime() ?? 0);
        if (input.observedAt.getTime() < lastDecisionWrite) return kycDocument;
      }

      if (input.source !== 'session_created' &&
          mappedStatus === KycStatus.PENDING &&
          !['in review', 'resubmitted', 'awaiting user'].includes(statusText.trim().toLowerCase()) &&
          kycDocument.status !== KycStatus.PENDING) {
        // A delayed start event is not a revocation. Current-session In Review /
        // Resubmitted updates remain supported (e.g. ongoing AML monitoring).
        return kycDocument;
      }

      const sameSession = kycDocument.diditSessionId === sessionId;
      const configured = configuredDiditWorkflow(this.configService);
      const binding = creating ? configured : sameSession ? kycDocument.diditWorkflowId : null;
      if ((creating || mappedStatus === KycStatus.APPROVED) &&
          !matchesDiditWorkflow(this.configService, input.payload, binding)) {
        throw new BadGatewayException({
          code: 'KYC_PROVIDER_WORKFLOW_MISMATCH',
          message: 'Le parcours de vérification ne correspond pas au dossier attendu.',
        });
      }
      const metadata = this.sanitizeDiditPayloadForStorage(diditPayload, input.source);
      const reviewRequired = (sameSession && kycDocument.providerMetadata?.reviewRequired === true) ||
        requiresIdentityReview(input.payload, user, this.extractDiditWarningCodes(diditPayload));
      if (reviewRequired) {
        metadata.reviewRequired = true;
        if (mappedStatus === KycStatus.APPROVED &&
            !(sameSession && kycDocument.reviewedBy && kycDocument.status === KycStatus.APPROVED)) {
          mappedStatus = KycStatus.PENDING;
        }
      }
      if (!sameSession) {
        kycDocument.reviewedBy = null;
        kycDocument.reviewedAt = null;
        kycDocument.diditSessionNumber = null;
      }
      kycDocument.provider = KycProvider.DIDIT;
      kycDocument.diditSessionId = sessionId ?? kycDocument.diditSessionId;
      kycDocument.diditSessionNumber =
        this.extractSessionNumber(diditPayload) ??
        kycDocument.diditSessionNumber ??
        null;
      kycDocument.diditWorkflowId = binding ?? this.extractWorkflowId(diditPayload);
      kycDocument.diditVendorData =
        diditVendorData ?? kycDocument.diditVendorData;
      kycDocument.diditSessionStatus = statusText;
      kycDocument.diditLastSyncedAt = now;
      kycDocument.providerMetadata = metadata;

      if (kycDocument.status !== mappedStatus) {
        // A provider decision must not be attributed to an earlier admin.
        // Keep the last decision date through pending states, then advance it
        // only on a new terminal decision (never on a repeated sync/webhook).
        kycDocument.reviewedBy = null;
        if (mappedStatus !== KycStatus.PENDING) {
          kycDocument.reviewedAt = new Date(
            Math.max(now.getTime(), (kycDocument.reviewedAt?.getTime() ?? 0) + 1),
          );
        }
      }
      kycDocument.status = mappedStatus;
      kycDocument.rejectionReason =
        mappedStatus === KycStatus.REJECTED
          ? kycDocument.reviewedBy && kycDocument.rejectionReason
            ? kycDocument.rejectionReason
            : this.extractRejectionReason(statusText, diditPayload)
          : null;

      const savedKyc = await kycRepository.save(kycDocument);
      if (this.evidence?.fullDataEnabled?.()) {
        await this.evidence.enqueue(manager, savedKyc, diditPayload);
      } else if (input.source !== 'session_created') {
        await this.evidence?.enqueue(manager, savedKyc);
      }

      let userStatusChanged = false;
      const mayUpdateStatus = user.isActive &&
        ![UserStatus.SUSPENDED, UserStatus.INACTIVE].includes(user.status);

      if (mappedStatus === KycStatus.APPROVED) {
        if (mayUpdateStatus) {
          const nextStatus = UserStatus.ACTIVE;
          userStatusChanged = user.status !== nextStatus;
          user.status = nextStatus;
        }
      } else if (
        [KycStatus.PENDING, KycStatus.REJECTED].includes(savedKyc.status) &&
        mayUpdateStatus
      ) {
        const nextStatus = UserStatus.PENDING_KYC;
        userStatusChanged = user.status !== nextStatus;
        user.status = nextStatus;
      }

      if (userStatusChanged) {
        await userRepository.update(user.id, { status: user.status });
      }

      await activateRequestedDriver(manager, user.id);

      return savedKyc;
    });
  }

  private findLatestUserKyc(userId: string): Promise<KycDocument | null> {
    return this.kycDocumentRepository.findOne({
      where: { userId },
      order: LATEST_IDENTITY_ORDER,
    });
  }

  private async findKycForSessionAndUser(
    sessionId: string,
    userId: string,
  ): Promise<KycDocument | null> {
    const bySession = await this.kycDocumentRepository.findOne({
      where: { diditSessionId: sessionId },
    });

    if (bySession) {
      if (bySession.userId !== userId) {
        throw new ForbiddenException(
          'Cette session KYC Didit appartient a un autre utilisateur.',
        );
      }
      return bySession;
    }

    return null;
  }

  private getRequiredDiditApiConfig(): {
    apiKey: string;
    workflowId: string;
    baseUrl: string;
  } {
    const config = this.getOptionalDiditApiConfig();

    if (!config?.apiKey || !config.workflowId) {
      throw new ServiceUnavailableException({
        error: 'Service KYC non configuré',
        code: 'KYC_PROVIDER_NOT_CONFIGURED',
        message:
          "La vérification d'identité est temporairement indisponible. Le support technique doit finaliser sa configuration.",
      });
    }

    return config;
  }

  private getOptionalDiditApiConfig(): {
    apiKey: string;
    workflowId: string;
    baseUrl: string;
  } | null {
    const enabled =
      this.configService.get<string>('DIDIT_KYC_ENABLED') === 'true' ||
      ['didit', 'aws'].includes(this.configService.get<string>('KYC_PROVIDER') ?? '');

    if (!enabled) {
      return null;
    }

    const apiKey =
      this.configService.get<string>('DIDIT_API_KEY') ||
      this.configService.get<string>('DIDIT_KYC_API_KEY');
    const workflowId =
      this.configService.get<string>('DIDIT_WORKFLOW_ID') ||
      this.configService.get<string>('DIDIT_KYC_WORKFLOW_ID');
    if (!apiKey || !workflowId) {
      return null;
    }

    return {
      apiKey,
      workflowId,
      baseUrl: DIDIT_API_ORIGIN,
    };
  }

  private verifyWebhookSignature(
    headers: Record<string, string | string[] | undefined>,
    payload: DiditPayload,
  ): DiditWebhookSignatureVerification {
    const requireSignature =
      this.configService.get<string>('DIDIT_WEBHOOK_REQUIRE_SIGNATURE') !==
      'false';
    const secret =
      this.configService.get<string>('DIDIT_WEBHOOK_SECRET') ||
      this.configService.get<string>('DIDIT_KYC_WEBHOOK_SECRET');

    if (!secret) {
      if (requireSignature) {
        throw new UnauthorizedException(
          "Le secret webhook Didit n'est pas configuré.",
        );
      }
      this.logger.warn(
        'Didit webhook signature check bypassed because DIDIT_WEBHOOK_REQUIRE_SIGNATURE=false.',
      );
      return { method: 'bypassed' };
    }

    const signature = this.getHeader(headers, 'x-signature-v2');
    const signatureSimple = this.getHeader(headers, 'x-signature-simple');
    const timestamp = this.getHeader(headers, 'x-timestamp');

    if ((!signature && !signatureSimple) || !timestamp) {
      throw new UnauthorizedException('Webhook Didit non signe.');
    }

    const configuredTolerance = Number(
      this.configService.get<string>('DIDIT_WEBHOOK_TOLERANCE_SECONDS'),
    );
    const toleranceSeconds =
      Number.isFinite(configuredTolerance) && configuredTolerance > 0
        ? configuredTolerance
        : DIDIT_SIGNATURE_TOLERANCE_SECONDS;
    const timestampMs = this.parseWebhookTimestamp(timestamp);
    const eventPayload = this.unwrapDiditPayload(payload);
    const signedTimestampMs = this.parseWebhookTimestamp(
      eventPayload.timestamp !== undefined
        ? eventPayload.timestamp
        : payload.timestamp,
    );
    const envelopeTimestampMs = payload.timestamp === undefined
      ? signedTimestampMs
      : this.parseWebhookTimestamp(payload.timestamp);

    // X-Timestamp alone is not authenticated by V2. Bind freshness to the
    // signed body, including legacy wrapped payloads, and reject ambiguities.
    if (
      timestampMs === null ||
      signedTimestampMs === null ||
      timestampMs !== signedTimestampMs ||
      envelopeTimestampMs !== signedTimestampMs ||
      Math.abs(Date.now() - signedTimestampMs) > toleranceSeconds * 1000
    ) {
      throw new UnauthorizedException('Horodatage du webhook Didit invalide ou expiré.');
    }

    const canonicalPayload = this.canonicalJson(payload);
    const expectedHex = createHmac('sha256', secret)
      .update(canonicalPayload)
      .digest('hex');
    const expectedBase64 = createHmac('sha256', secret)
      .update(canonicalPayload)
      .digest('base64');

    if (
      signature &&
      (this.safeCompareSignature(signature, expectedHex) ||
        this.safeCompareSignature(signature, expectedBase64))
    ) {
      return { method: 'v2' };
    }

    if (signature) {
      throw new UnauthorizedException('Signature webhook Didit invalide.');
    }

    if (
      signatureSimple &&
      this.verifySimpleSignature(payload, signatureSimple, secret)
    ) {
      return { method: 'simple' };
    }

    throw new UnauthorizedException('Signature webhook Didit invalide.');
  }

  private verifySimpleSignature(
    payload: DiditPayload,
    signature: string,
    secret: string,
  ): boolean {
    const eventPayload = this.unwrapDiditPayload(payload);
    const signedTimestamp = String(eventPayload.timestamp ?? payload.timestamp);
    const sessionId = this.extractSessionId(eventPayload) ?? '';
    const status = this.asNullableString(eventPayload.status) ?? '';
    const webhookType =
      this.asNullableString(
        eventPayload.webhook_type ?? eventPayload.webhookType,
      ) ?? '';
    const canonicalString = [
      signedTimestamp,
      sessionId,
      status,
      webhookType,
    ].join(':');
    const expectedHex = createHmac('sha256', secret)
      .update(canonicalString)
      .digest('hex');

    return this.safeCompareSignature(signature, expectedHex);
  }

  private getHeader(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | null {
    const direct = headers[name] ?? headers[name.toLowerCase()];
    const value = Array.isArray(direct) ? direct[0] : direct;
    return value ? String(value).trim() : null;
  }

  private parseWebhookTimestamp(timestamp: unknown): number | null {
    if (typeof timestamp !== 'string' && typeof timestamp !== 'number') return null;
    if (typeof timestamp === 'string' && !timestamp.trim()) return null;
    const numeric = Number(timestamp);

    if (Number.isFinite(numeric)) {
      if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
      return numeric >= 1_000_000_000_000 ? numeric : numeric * 1000;
    }

    const parsed = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  }

  private safeCompareSignature(provided: string, expected: string): boolean {
    const normalizedProvided = provided.replace(/^sha256=/i, '').trim();

    try {
      const providedBuffer = Buffer.from(normalizedProvided);
      const expectedBuffer = Buffer.from(expected);

      return (
        providedBuffer.length === expectedBuffer.length &&
        timingSafeEqual(providedBuffer, expectedBuffer)
      );
    } catch {
      return false;
    }
  }

  private canonicalJson(payload: unknown): string {
    return JSON.stringify(this.sortJsonValue(payload));
  }

  private sortJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.sortJsonValue(item));
    }

    if (value && typeof value === 'object') {
      return Object.keys(value as Record<string, unknown>)
        .sort()
        .reduce<Record<string, unknown>>((result, key) => {
          const item = (value as Record<string, unknown>)[key];
          if (item !== undefined) {
            result[key] = this.sortJsonValue(item);
          }
          return result;
        }, {});
    }

    return value;
  }

  private unwrapDiditPayload(payload: unknown): DiditPayload {
    if (!payload || typeof payload !== 'object') {
      return {};
    }

    const objectPayload = payload as DiditPayload;
    const nestedData = objectPayload.data;

    if (
      nestedData &&
      typeof nestedData === 'object' &&
      !Array.isArray(nestedData)
    ) {
      return nestedData as DiditPayload;
    }

    return objectPayload;
  }

  private mapDiditStatus(status?: string | null): KycStatus {
    const normalized = this.normalizeStatus(status);

    if (['approved', 'accept', 'accepted'].includes(normalized)) {
      return KycStatus.APPROVED;
    }

    if (
      [
        'declined',
        'rejected',
        'reject',
        'expired',
        'abandoned',
        'kyc expired',
      ].includes(normalized)
    ) {
      return KycStatus.REJECTED;
    }

    return KycStatus.PENDING;
  }

  private normalizeStatus(status?: string | null): string {
    return String(status ?? '')
      .trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  private extractSessionId(
    payload: DiditSessionResponse | DiditPayload,
  ): string | null {
    return this.asNullableString(
      payload.sessionId ??
        payload.session_id ??
        payload.verification_session_id ??
        payload.id,
    );
  }

  private extractSessionNumber(
    payload: DiditSessionResponse | DiditPayload,
  ): number | null {
    const value = payload.sessionNumber ?? payload.session_number;
    const numeric = Number(value);

    return Number.isFinite(numeric) ? numeric : null;
  }

  private extractSessionUrl(payload: DiditSessionResponse): string | null {
    return this.asNullableString(payload.url ?? payload.verification_url);
  }

  private extractVendorData(
    payload: DiditSessionResponse | DiditPayload,
  ): string | null {
    return this.asNullableString(payload.vendorData ?? payload.vendor_data);
  }

  private extractWorkflowId(
    payload: DiditSessionResponse | DiditPayload,
  ): string | null {
    return this.asNullableString(payload.workflowId ?? payload.workflow_id);
  }

  private asNullableString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }

    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private extractErrorMessage(payload: unknown): string | null {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const objectPayload = payload as Record<string, unknown>;
    const candidates = [
      objectPayload.message,
      objectPayload.detail,
      objectPayload.error,
    ];

    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
      if (Array.isArray(candidate) && candidate.length > 0) {
        return candidate.map((item) => String(item)).join(', ');
      }
    }

    return null;
  }

  private extractRejectionReason(
    status: string | null,
    payload: DiditPayload,
  ): string {
    const warningCodes = this.extractDiditWarningCodes(payload);
    const hasLegalNameMismatch = warningCodes.some(
      (code) =>
        code === 'FULL_NAME_MISMATCH_WITH_PROVIDED' ||
        (code.includes('NAME_MISMATCH') && code.includes('PROVIDED')),
    );

    if (hasLegalNameMismatch) {
      return 'Les noms du compte Zwanga ne correspondent pas à ceux extraits de la pièce d’identité. Corrigez vos prénom(s) et votre nom dans votre profil, puis relancez la vérification. Le post-nom est facultatif.';
    }

    const directCandidates = [
      payload.reason,
      payload.decline_reason,
      payload.declined_reason,
      payload.rejection_reason,
      payload.error_message,
    ];

    for (const candidate of directCandidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }

    const arrayCandidates = [payload.reasons, payload.decline_reasons];
    for (const candidate of arrayCandidates) {
      if (Array.isArray(candidate) && candidate.length > 0) {
        return candidate.map((item) => String(item)).join(', ');
      }
    }

    const label = status || 'rejetee';
    return `Didit n'a pas validé cette vérification d'identité. Statut reçu : ${label}.`;
  }

  private sanitizeDiditPayloadForStorage(
    payload: DiditPayload,
    source: string,
  ): Record<string, unknown> {
    const decision =
      payload.decision && typeof payload.decision === 'object'
        ? (payload.decision as Record<string, unknown>)
        : null;

    return {
      source,
      sessionId: this.extractSessionId(payload),
      sessionNumber: this.extractSessionNumber(payload),
      status: this.asNullableString(payload.status),
      vendorData: this.extractVendorData(payload),
      workflowId: this.extractWorkflowId(payload),
      webhookType: this.asNullableString(
        payload.webhook_type ?? payload.webhookType,
      ),
      syncedAt: new Date().toISOString(),
      warningCodes: this.extractDiditWarningCodes(payload),
      decisionSummary: decision
        ? {
            status: this.asNullableString(decision.status),
            kyc: this.extractNestedStatus(decision, 'kyc'),
            aml: this.extractNestedStatus(decision, 'aml'),
            liveness: this.extractNestedStatus(decision, 'liveness'),
            document: this.extractNestedStatus(decision, 'document'),
          }
        : null,
    };
  }

  private extractDiditWarningCodes(payload: unknown): string[] {
    const warningCodes = new Set<string>();

    const visit = (value: unknown, depth: number) => {
      if (depth > 8 || !value || typeof value !== 'object') {
        return;
      }

      if (Array.isArray(value)) {
        value.forEach((item) => visit(item, depth + 1));
        return;
      }

      const objectValue = value as Record<string, unknown>;
      const warnings = objectValue.warnings;
      if (Array.isArray(warnings)) {
        warnings.forEach((warning) => {
          if (
            !warning ||
            typeof warning !== 'object' ||
            Array.isArray(warning)
          ) {
            return;
          }

          const warningObject = warning as Record<string, unknown>;
          const code = this.asNullableString(
            warningObject.risk ??
              warningObject.code ??
              warningObject.warning_code,
          );
          if (code) {
            warningCodes.add(code.trim().toUpperCase());
          }
        });
      }

      Object.values(objectValue).forEach((item) => visit(item, depth + 1));
    };

    visit(payload, 0);
    return Array.from(warningCodes).sort();
  }

  private extractNestedStatus(
    payload: Record<string, unknown>,
    key: string,
  ): string | null {
    const nested = payload[key];

    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return this.asNullableString((nested as Record<string, unknown>).status);
    }

    return null;
  }
}
