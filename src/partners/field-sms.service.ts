import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { SmsRepository } from '../sms-marketing/sms.repository';
import { SmsMarketingConfig } from '../sms-marketing/sms.config';
import { MobishastraMarketingTransport } from '../sms-marketing/mobishastra-marketing.transport';
import { SmsAudienceDto } from '../sms-marketing/sms.dto';
import {
  GSM_BASIC,
  GSM_EXTENDED,
  renderSms,
  smsError,
  smsLength,
} from '../sms-marketing/sms.policy';
import { FIELD_SMS_MAX_RECIPIENTS, FieldSmsDto } from './field-sms.dto';
import { PartnersService } from './partners.service';

/** Deux SMS au plus par filleul : le message de l'agent, son prénom et le lien de désinscription. */
export const FIELD_SMS_MAX_SEGMENTS = 2;

/**
 * Adresse web ou schéma d'URL : l'expéditeur Zwanga ne doit pas servir à diffuser des liens.
 * Extensions en minuscules seulement : « attend.Me voici » (espace oublié) reste un texte.
 */
const LINK_TLDS = [
  'com',
  'net',
  'org',
  'cd',
  'app',
  'io',
  'me',
  'ly',
  'co',
  'info',
  'biz',
  'xyz',
  'link',
  'site',
  'online',
  'top',
  'click',
  'fr',
  'be',
  'africa',
  'store',
  'shop',
  'live',
  'gl',
  'gle',
  'tk',
];
const LINKS = [
  /\b[A-Za-z][\w+.-]*:\/\//,
  /\b[wW]{3}\./,
  new RegExp(String.raw`\b[\w-]+\.(?:${LINK_TLDS.join('|')})\b`),
];
export const hasLink = (message: string) =>
  LINKS.some((link) => link.test(message));

const GSM = GSM_BASIC + GSM_EXTENDED;

/**
 * « â », « ç », « ê »… hors alphabet SMS de base feraient passer tout le message en Unicode
 * (70 caractères au lieu de 160 par SMS) : dans les prénoms, on garde la lettre sans accent.
 */
export function gsmFriendly(value: string): string {
  let out = '';
  for (const char of value) {
    if (GSM.includes(char)) {
      out += char;
      continue;
    }
    const plain = char.normalize('NFD').replace(/[̀-ͯ]/g, '');
    out += plain && [...plain].every((c) => GSM.includes(c)) ? plain : char;
  }
  return out;
}

export const EXCLUSION_REASONS = [
  'notReferral',
  'inactiveAccount',
  'noPhone',
  'invalidPhone',
  'unverifiedPhone',
  'optedOut',
  'frequencyCap',
  'duplicates',
] as const;
type Exclusion = (typeof EXCLUSION_REASONS)[number];

type Summary = {
  recipients: number;
  segments: number;
  excluded: Record<Exclusion, number>;
};
type SendResult = Summary & { campaignId: string | null; replayed: boolean };
type RecentSend = {
  id: string;
  message: string;
  status: string;
  createdAt: Date;
  recipients: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
};

type Candidate = {
  id: string;
  firstName: string | null;
  phone: string | null;
  reason: Exclusion | null;
};

/** « Grace (agent Zwanga) : » : le filleul sait qui lui écrit sous l'expéditeur Zwanga. */
export function fieldSmsPrefix(firstName: string | null | undefined): string {
  let name = '';
  for (const char of gsmFriendly((firstName ?? '').trim().split(/\s+/u)[0])) {
    if (name.length + char.length > 20) break;
    name += char;
  }
  return name ? `${name} (agent Zwanga) : ` : 'Votre agent Zwanga : ';
}

// Review signals only. Never write the message or the recipient to the logs.
export function fieldMessageSignals(text: string): string[] {
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const signals: string[] = [];
  if (/\b(?:pin|otp|code|mot de passe|password)\b/.test(normalized)) signals.push('credentials');
  if (/(?:\d\s*(?:fc|cdf|usd|dollars?|francs?)\b|\d\s*\$|\$\s*\d)/.test(normalized))
    signals.push('amount');
  return signals;
}

export function validateFieldMessage(message: string): void {
  if (!message.trim()) smsError('SMS_INVALID_MESSAGE', 'Saisissez un message.');
  if (/[{}]/.test(message.replace(/\{prenom\}/gi, '')))
    smsError('SMS_UNKNOWN_PLACEHOLDER', 'Seul le champ {prenom} est autorisé.');
  if (hasLink(message))
    smsError(
      'SMS_LINKS_FORBIDDEN',
      'Les liens ne sont pas autorisés dans un SMS d’agent.',
    );
}

/**
 * SMS d'un agent terrain à ses filleuls, envoyés par Zwanga. Le service réutilise la chaîne SMS
 * promotionnelle (désinscriptions, plafond de fréquence, budget, plage horaire, file d'envoi) ;
 * les numéros restent côté serveur et ne sont jamais renvoyés à l'agent.
 */
@Injectable()
export class FieldSmsService {
  private readonly logger = new Logger(FieldSmsService.name);

  constructor(
    private readonly partners: PartnersService,
    private readonly repository: SmsRepository,
    private readonly config: SmsMarketingConfig,
    private readonly transport: MobishastraMarketingTransport,
  ) {}

  /** Réglages lisibles même si la configuration SMS est incomplète : l'écran explique pourquoi. */
  private settings() {
    try {
      return {
        window: this.config.window,
        open: this.config.open(),
        dailyLimit: this.config.fieldDailyLimit,
        frequencyCapDays: this.config.frequencyDays,
        suffix: this.config.suffix(),
      };
    } catch {
      return null;
    }
  }

  private unavailable(): string | null {
    if (!this.config.enabled) return 'SMS_DISABLED';
    if (!this.transport.configured() || !this.settings())
      return 'SMS_NOT_CONFIGURED';
    return null;
  }

  private async agentName(m: EntityManager, userId: string) {
    const [agent] = await m.query<{ firstName: string | null }[]>(
      'SELECT "firstName" FROM users WHERE id=$1',
      [userId],
    );
    return agent?.firstName ?? null;
  }

  private async usedToday(m: EntityManager, userId: string): Promise<number> {
    const [row] = await m.query<{ n: number }[]>(
      `SELECT count(*)::int n FROM sms_campaign_recipients r JOIN sms_campaigns c ON c.id=r."campaignId"
      WHERE c.kind='field' AND c."createdById"=$1 AND r.status<>'skipped'
      AND c."createdAt">=date_trunc('day',now() AT TIME ZONE 'Africa/Kinshasa') AT TIME ZONE 'Africa/Kinshasa'`,
      [userId],
    );
    return row.n;
  }

  async status(userId: string, organizationId: string) {
    const member = await this.partners.fieldMember(userId, organizationId);
    const settings = this.settings();
    const unavailable = this.unavailable();
    return this.repository.transaction(async (m) => {
      const used = await this.usedToday(m, userId);
      // Historique sans numéro : le texte envoyé (sans lien de désinscription) et les compteurs.
      const recent = await m.query<RecentSend[]>(
        `SELECT c.id,c.message,c.status,c."createdAt",count(r.id)::int recipients,
        count(*) FILTER (WHERE r.status IN ('queued','sending'))::int queued,
        count(*) FILTER (WHERE r.status IN ('sent','delivered'))::int sent,
        count(*) FILTER (WHERE r.status='failed')::int failed,
        count(*) FILTER (WHERE r.status='skipped')::int skipped
        FROM sms_campaigns c LEFT JOIN sms_campaign_recipients r ON r."campaignId"=c.id
        WHERE c.kind='field' AND c."createdById"=$1 AND c."organizationId"=$2
        GROUP BY c.id ORDER BY c."createdAt" DESC,c.id DESC LIMIT 5`,
        [userId, organizationId],
      );
      const dailyLimit = settings?.dailyLimit ?? 0;
      return {
        enabled: !unavailable,
        unavailableReason: unavailable,
        organizationActive: member.organization.status === 'ACTIVE',
        sendingWindow: settings?.window ?? null,
        windowOpen: settings?.open ?? false,
        dailyLimit,
        usedToday: used,
        remainingToday: Math.max(0, dailyLimit - used),
        maxRecipients: FIELD_SMS_MAX_RECIPIENTS,
        maxSegments: FIELD_SMS_MAX_SEGMENTS,
        frequencyCapDays: settings?.frequencyCapDays ?? null,
        prefix: fieldSmsPrefix(await this.agentName(m, userId)),
        suffixExample: settings?.suffix ?? null,
        recent,
      };
    });
  }

  async send(userId: string, organizationId: string, dto: FieldSmsDto) {
    const unavailable = this.unavailable();
    if (unavailable)
      smsError(
        unavailable,
        'L’envoi de SMS n’est pas encore activé par Zwanga.',
        503,
      );
    await this.partners.fieldMember(userId, organizationId, true);
    const message = dto.message.replace(/\r\n?/g, '\n').trim();
    validateFieldMessage(message);
    const signals = fieldMessageSignals(message);
    const ids = [
      ...new Set(dto.referralIds.map((id) => id.toLowerCase())),
    ].sort((a, b) => a.localeCompare(b));
    const suffix = this.config.suffix();
    const dailyLimit = this.config.fieldDailyLimit;
    const result = await this.repository.transaction<SendResult>(async (m) => {
      // Un agent à la fois : le quota du jour et la clé de la demande restent cohérents.
      await m.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `sms-field:${userId}`,
      ]);
      const key = `field:${userId}:${dto.requestId}`;
      const fingerprint = { organizationId, ids, message };
      const [existing] = await m.query<{ id: string; estimate: Summary }[]>(
        'SELECT id,estimate FROM sms_campaigns WHERE "requestKey"=$1',
        [key],
      );
      if (existing) {
        await this.repository.intent(m, key, existing.id, fingerprint);
        return {
          ...existing.estimate,
          campaignId: existing.id,
          replayed: true,
        };
      }
      const agentFirstName = await this.agentName(m, userId);
      const text = fieldSmsPrefix(agentFirstName) + message;
      if (
        smsLength(renderSms(text, null, suffix)).segments >
        FIELD_SMS_MAX_SEGMENTS
      )
        smsError(
          'SMS_MESSAGE_TOO_LONG',
          'Le message dépasse deux SMS. Raccourcissez-le.',
        );
      const candidates = await m.query<Candidate[]>(
        `SELECT u.id,u."firstName",c.phone,
        CASE WHEN u."deletedAt" IS NOT NULL OR NOT u."isActive" OR u.status IN ('inactive','suspended')
            OR u.role NOT IN ('driver','passenger') THEN 'inactiveAccount'
          WHEN u.phone IS NULL OR btrim(u.phone)='' THEN 'noPhone'
          WHEN c.phone IS NULL OR c.phone !~ '^\\+[1-9][0-9]{6,14}$' THEN 'invalidPhone'
          WHEN NOT u."isPhoneVerified" THEN 'unverifiedPhone'
          WHEN EXISTS(SELECT 1 FROM sms_opt_outs o WHERE o.phone=c.phone AND o."removedAt" IS NULL) THEN 'optedOut'
          WHEN EXISTS(SELECT 1 FROM sms_campaign_recipients r WHERE r.phone=c.phone
            AND (r.status IN ('queued','sending') OR (r.status IN ('sent','delivered') AND r."sentAt">now()-$3::int*interval '1 day')))
            THEN 'frequencyCap'
          ELSE NULL END reason
        FROM referral_profiles p JOIN users u ON u.id=p."userId"
        CROSS JOIN LATERAL (SELECT zwanga_canonical_phone(u.phone) phone) c
        WHERE p."referredByUserId"=$1 AND p."userId"=ANY($2::uuid[])
        ORDER BY u.id`,
        [userId, ids, this.config.frequencyDays],
      );
      const excluded = Object.fromEntries(
        EXCLUSION_REASONS.map((reason) => [reason, 0]),
      ) as Record<Exclusion, number>;
      // Même réponse pour un compte inconnu et pour le filleul d'un autre agent.
      excluded.notReferral = ids.length - candidates.length;
      const phones = new Set<string>();
      const eligible: Candidate[] = [];
      for (const row of candidates) {
        if (row.reason) excluded[row.reason]++;
        else if (phones.has(row.phone!)) excluded.duplicates++;
        else {
          phones.add(row.phone!);
          eligible.push({
            ...row,
            firstName: row.firstName && gsmFriendly(row.firstName),
          });
        }
      }
      if (!eligible.length)
        return {
          campaignId: null,
          recipients: 0,
          segments: 0,
          excluded,
          replayed: false,
        };
      const used = await this.usedToday(m, userId);
      if (used + eligible.length > dailyLimit)
        smsError(
          'SMS_FIELD_DAILY_LIMIT',
          used >= dailyLimit
            ? 'Vous avez atteint votre limite de SMS pour aujourd’hui.'
            : `Vous pouvez encore envoyer ${dailyLimit - used} SMS aujourd’hui.`,
          429,
        );
      let segments = 0;
      for (const row of eligible) {
        const count = smsLength(
          renderSms(text, row.firstName, suffix),
        ).segments;
        if (count > FIELD_SMS_MAX_SEGMENTS)
          smsError(
            'SMS_MESSAGE_TOO_LONG',
            'Avec le prénom de certains filleuls, le message dépasse deux SMS. Raccourcissez-le.',
          );
        segments += count;
      }
      const summary: Summary = {
        recipients: eligible.length,
        segments,
        excluded,
      };
      const audience = { ...new SmsAudienceDto(), phones: [...phones] };
      const [campaign] = await m.query<{ id: string }[]>(
        `INSERT INTO sms_campaigns(name,message,audience,status,"startedAt","createdById","launchedById",
          "expectedRecipients",estimate,"requestKey",kind,"organizationId")
        VALUES($1,$2,$3,'sending',now(),$4,$4,$5,$6,$7,'field',$8) RETURNING id`,
        [
          `Agent terrain · ${agentFirstName?.trim() || 'sans prénom'}`.slice(
            0,
            80,
          ),
          text,
          JSON.stringify(audience),
          userId,
          eligible.length,
          JSON.stringify(summary),
          key,
          organizationId,
        ],
      );
      await this.repository.intent(m, key, campaign.id, fingerprint);
      // Même rendu et même code de désinscription que les campagnes d'administration.
      await m.query(
        `WITH input AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,phone text,name text)),
        frozen AS MATERIALIZED (SELECT id,phone,sms_render($3,name,$4) rendered,sms_new_code() code FROM input)
        INSERT INTO sms_campaign_recipients ("campaignId","userId",phone,"renderedText",segments,"optOutCode")
        SELECT $1::uuid,id,phone,left(rendered,length(rendered)-8)||code,sms_segments(rendered),code FROM frozen`,
        [
          campaign.id,
          JSON.stringify(
            eligible.map((row) => ({
              id: row.id,
              phone: row.phone,
              name: row.firstName,
            })),
          ),
          text,
          suffix,
        ],
      );
      await this.repository.audit(m, userId, 'field_send', campaign.id, {
        organizationId,
        ...summary,
        ...(signals.length ? { signals } : {}),
      });
      return { ...summary, campaignId: campaign.id, replayed: false };
    });
    if (result.campaignId && !result.replayed && signals.length)
      this.logger.warn(
        `FIELD_SMS_REVIEW campaign=${result.campaignId} signals=${signals.join(',')}`,
      );
    if (result.campaignId && !result.replayed)
      this.logger.log(
        `Field SMS queued: agent=${userId} organization=${organizationId} campaign=${result.campaignId} recipients=${result.recipients}`,
      );
    const settings = this.settings();
    return {
      ...result,
      sendingWindow: settings?.window ?? null,
      windowOpen: settings?.open ?? false,
    };
  }
}
