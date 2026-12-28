import { context } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import { SmsMarketingConfig } from './sms.config';
import type { SmsAudienceDto } from './sms.dto';
import type { SmsResult } from './mobishastra-marketing.transport';
import { smsError } from './sms.policy';

export const retentionEnabled = (c: SmsMarketingConfig) =>
  c.env.get('RETENTION_ENABLED') === 'true' &&
  c.env.get('MOBILE_OPERATIONS_ENABLED') === 'true';

export function retentionRules(c: SmsMarketingConfig) {
  if (!retentionEnabled(c))
    smsError('RETENTION_DISABLED', 'Suivi de rétention indisponible.', 503);
  return {
    days: c.number('RETENTION_DAYS', 7, 90),
    delay: c.number('RETENTION_WAIT_HOURS', 72, 720),
    cap: c.number('RETENTION_MAX_30D', 2, 10),
  };
}

// Keep source rows per installation. A newer login or another active device
// vetoes outreach, even when the admin filters by a single OS/version.
export function retentionCtes(c: SmsMarketingConfig, onlyUser = false) {
  const { days, delay, cap } = retentionRules(c);
  return `observations AS MATERIALIZED (
    SELECT i.id,i."userId",i."updatedAt",i.platform,i.version,i."invalidSince",i."returnedAt",
      i."tokenRefreshedAt",i."retentionSignals",i."createdAt"
    FROM app_update_installations i WHERE i."userId" IS NOT NULL
      AND NOT i."mobileMetadata" ? 'deletedAt'
      AND i."mobileMetadata"->>'environment'='production' ${onlyUser ? 'AND i."userId"=$1' : ''}
  ), contacts AS (
    SELECT o."userId",max(o."updatedAt") AS last_seen,max(o."invalidSince") AS invalid_at,
      count(*) FILTER (WHERE o."updatedAt" > now()-interval '${days} days')::int AS active_count
    FROM observations o GROUP BY o."userId"
  ), history AS (
    SELECT r."userId",max(r."sentAt") AS last_send,
      count(*)::int AS attempts
    FROM sms_campaign_recipients r JOIN sms_campaigns campaign ON campaign.id=r."campaignId"
    WHERE campaign.audience->>'retention' IS NOT NULL AND r."sentAt" IS NOT NULL AND r."sentAt">now()-interval '30 days'
      ${onlyUser ? 'AND r."userId"=$1' : ''} GROUP BY r."userId"
  ), lifecycle AS (
    SELECT p.*,h.last_send,COALESCE(h.attempts,0) AS attempts,
      CASE WHEN greatest(p.last_seen,u."lastLoginAt")>now()-interval '${days} days' THEN 'active'
           WHEN p.invalid_at>=greatest(p.last_seen,u."lastLoginAt") THEN 'probable'
           ELSE 'inactive' END AS segment,
      CASE WHEN h.attempts>=${cap} THEN 'retentionCap'
           WHEN p.invalid_at>=greatest(p.last_seen,u."lastLoginAt")
             AND p.invalid_at>now()-interval '${delay} hours' THEN 'retentionWait'
           ELSE NULL END AS blocked
    FROM contacts p JOIN users u ON u.id=p."userId" LEFT JOIN history h ON h."userId"=u.id
  )`;
}

export const phoneProof = (phoneSql: string) =>
  `sha256(convert_to(zwanga_canonical_phone(${phoneSql}),'UTF8'))`;
export const consentSql = (channel: 'sms' | 'whatsapp') =>
  `EXISTS(SELECT 1 FROM retention_choices rc WHERE rc."userId"=u.id AND rc.channel='${channel}'
    AND rc.accepted AND rc."phoneProof"=${phoneProof('u.phone')})`;

export function whatsappTemplate(c: SmsMarketingConfig) {
  const val = (name: string) =>
    c.env.get<string>('RETENTION_WHATSAPP_' + name)?.trim() ?? '';
  const template = val('TEMPLATE'),
    language = val('LANGUAGE'),
    sender = val('PHONE_ID'),
    version = val('API_VERSION'),
    token = val('TOKEN'),
    message = val('TEXT');
  if (
    !retentionEnabled(c) ||
    val('APPROVED') !== 'true' ||
    !c.baseUrl ||
    !token ||
    !/^[a-z0-9_]+$/.test(template) ||
    !/^[a-z]{2}(_[A-Z]{2})?$/.test(language) ||
    !/^\d{5,30}$/.test(sender) ||
    !/^v\d+\.\d+$/.test(version) ||
    !message ||
    /[{}]/.test(message)
  )
    return null;
  return { template, language, sender, version, token, message };
}

export function validateRetention(
  c: SmsMarketingConfig,
  a: SmsAudienceDto,
  message: string,
) {
  if (!a.retention && !a.retentionChannel) return;
  retentionRules(c);
  if (!a.retention || !a.retentionChannel || a.phones || !a.phoneVerifiedOnly)
    smsError(
      'SMS_INVALID_AUDIENCE',
      'Relance réservée aux comptes vérifiés par segment.',
    );
  if (
    a.retentionChannel === 'whatsapp' &&
    whatsappTemplate(c)?.message !== message
  )
    smsError('WHATSAPP_TEMPLATE_REQUIRED', 'Modèle WhatsApp approuvé requis.');
}

// Exactly one parameter in the approved marketing template, the unsubscribe URL.
// Never fall back to SMS on rejection or on an unknown provider outcome.
export async function sendRetentionWhatsapp(
  c: SmsMarketingConfig,
  phone: string,
  text: string,
): Promise<SmsResult> {
  const template = whatsappTemplate(c);
  const code = text.slice(-8);
  if (
    !template ||
    !/^[A-Za-z0-9]{8}$/.test(code) ||
    text !== template.message + c.suffix(code)
  )
    return { accepted: false, code: 'WHATSAPP_TEMPLATE_REQUIRED' };
  try {
    const response = await context.with(suppressTracing(context.active()), () =>
      fetch(
        `https://graph.facebook.com/${template.version}/${template.sender}/messages`,
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: {
            Authorization: 'Bearer ' + template.token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: phone.slice(1),
            type: 'template',
            template: {
              name: template.template,
              language: { code: template.language },
              components: [
                {
                  type: 'body',
                  parameters: [{ type: 'text', text: c.baseUrl + code }],
                },
              ],
            },
          }),
        },
      ),
    );
    if (!response.ok) return { accepted: false, code: 'WHATSAPP_REJECTED' };
    const data = (await response.json()) as { messages?: { id?: string }[] };
    if (data.messages?.[0]?.id) return { accepted: true };
  } catch {
    /* No provider body, number, or credentials in logs. */
  }
  return { accepted: false, code: 'PROVIDER_NOT_CONFIRMED' };
}
