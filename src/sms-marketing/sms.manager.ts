import type { EntityManager } from 'typeorm';
import { smsError } from './sms.policy';
import type { SmsAudienceDto } from './sms.dto';

export function assertManagerAudience(role: string, audience: SmsAudienceDto) {
  if (
    role === 'marketing_manager' &&
    (audience?.phones != null || audience?.phoneVerifiedOnly === false)
  )
    smsError(
      'SMS_FORBIDDEN',
      'Sélectionnez un segment de comptes vérifiés sans liste nominative.',
      403,
    );
}
export function managerCampaignFilter(role: string) {
  return role === 'marketing_manager'
    ? `AND kind='admin' AND audience->>'phones' IS NULL AND coalesce(audience->>'phoneVerifiedOnly','true')='true'`
    : '';
}
export function assertManagerCampaign(
  role: string,
  row: { kind: string; audience: SmsAudienceDto },
) {
  if (role === 'marketing_manager' && row.kind !== 'admin')
    smsError('SMS_FORBIDDEN', 'Campagne hors du périmètre marketing.', 403);
  assertManagerAudience(role, row.audience);
}

const day = `(clock_timestamp() AT TIME ZONE 'Africa/Kinshasa')::date`;
export async function managerBudget(m: EntityManager) {
  const [row] =
    await m.query(`SELECT "dailyCredits", revision, CASE WHEN day=${day} THEN used ELSE 0 END used,
    ${day}::text AS day FROM marketing_sms_budget WHERE id`);
  if (!row) smsError('SMS_MANAGER_BUDGET', 'Budget indisponible.', 503);
  return { ...row, remaining: Math.max(0, row.dailyCredits - row.used) };
}
export async function assertManagerBudget(
  m: EntityManager,
  role: string,
  credits: number,
) {
  if (role !== 'marketing_manager') return;
  const { remaining } = await managerBudget(m);
  if (credits < 1 || credits > remaining)
    smsError(
      'SMS_MANAGER_BUDGET',
      'Audience vide ou budget marketing quotidien insuffisant.',
      409,
    );
}
// The existing sms_runtime lock serializes claims. Keep the cap atomic even
// when a second worker or a test submission attempts to spend the last credit.
export async function debitManagerBudget(
  m: EntityManager,
  credits: number,
): Promise<boolean> {
  const rows = await m.query(
    `WITH d AS MATERIALIZED (SELECT ${day} AS today), charged AS (
    UPDATE marketing_sms_budget b SET day=d.today, used=(CASE WHEN b.day=d.today THEN b.used ELSE 0 END)+$1
    FROM d WHERE b.id AND $1::int>0 AND (CASE WHEN b.day=d.today THEN b.used ELSE 0 END)+$1<=b."dailyCredits"
    RETURNING b.id) SELECT id FROM charged`,
    [credits],
  );
  return rows.length === 1;
}
