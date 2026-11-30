/** Parameterized, aggregate-only queries. No identifiers or SQL come from the request.
 * $1 start, $2 exclusive end, $3 first observed 25-CDF date, $4 first observed 10-CDF date.
 * Timestamp-without-zone columns are UTC; the repository sets the transaction time zone.
 */
export const TOKEN_VALUE_SCHEDULE = {
  initial: 100,
  intermediate: 25,
  current: 10,
} as const;
export const RATE_OBSERVATIONS_SQL = `WITH observations AS (
  SELECT "createdAt" AS at,"cashCommissionTokenValue" AS rate FROM bookings
  WHERE "cashCommissionTokenValue" IN (25,10)
  UNION ALL SELECT "paidAt",amount/NULLIF("tokenQuantity",0) FROM payment_transactions
  WHERE status='succeeded' AND purpose='wallet_top_up' AND currency='CDF' AND "tokenQuantity">0
)
SELECT min(at) FILTER(WHERE rate=25) AS "at25",min(at) FILTER(WHERE rate=10) AS "at10" FROM observations`;
const rate = (
  at: string,
) => `(CASE WHEN ${at}>=$4::timestamptz THEN ${TOKEN_VALUE_SCHEDULE.current}
  WHEN ${at}>=$3::timestamptz THEN ${TOKEN_VALUE_SCHEDULE.intermediate} ELSE ${TOKEN_VALUE_SCHEDULE.initial} END)`;

export const OPERATIONS_SQL = `WITH earnings AS (
  SELECT e.*,b."firstTripSubsidyApplied",b."zwangaSubsidyAmount" FROM driver_earnings e
  LEFT JOIN bookings b ON b.id=e."bookingId"
  WHERE e."createdAt">=$1 AND e."createdAt"<$2 AND e.currency='CDF' AND e.status<>'cancelled'
), wallet AS (
  SELECT w.*,coalesce(NULLIF(b."cashCommissionTokenValue",0),${rate('w."createdAt"')}) AS rate
  FROM wallet_ledger_entries w LEFT JOIN bookings b ON b.id=w."relatedEntityId"
    AND w."relatedEntityType" IN ('booking','trip_booking')
  WHERE w."createdAt">=$1 AND w."createdAt"<$2 AND w."accountType"='points'
), entries AS (
  SELECT e.*,c."creditFeeMinor",c."principalMinor",c."policyVersion" FROM asset_credit_entries e
  JOIN asset_credits c ON c.id=e."creditId" WHERE e."createdAt">=$1 AND e."createdAt"<$2
), events(id,segment,amount,tokens) AS (
  SELECT 'income.trip_commissions','trips',"commissionAmount",NULL::numeric FROM earnings WHERE "commissionAmount">0
  UNION ALL SELECT 'income.first_trip_subsidy','promotions',"zwangaSubsidyAmount",NULL FROM earnings WHERE "firstTripSubsidyApplied" AND "zwangaSubsidyAmount">0
  UNION ALL SELECT 'income.cash_commissions','trips',c."commissionAmount",NULL
    FROM cash_commissions c JOIN bookings b ON b.id=c."bookingId" WHERE c.state='captured'
      AND coalesce(b."cashReceivedAt",b."droppedOffAt")>=$1 AND coalesce(b."cashReceivedAt",b."droppedOffAt")<$2
  UNION ALL SELECT 'income.cash_penalties','trips',"penaltyAmount",NULL FROM driver_cash_exception_trips
    WHERE "confirmedAt">=$1 AND "confirmedAt"<$2 AND "penaltyAmount">0
  UNION ALL SELECT 'income.welcome_bonus','promotions',g.amount*${rate('g."createdAt"')},g.amount
    FROM welcome_bonus_grants g WHERE g."createdAt">=$1 AND g."createdAt"<$2
  UNION ALL SELECT CASE w.type WHEN 'subscription_payment' THEN 'income.subscriptions_tokens'
      WHEN 'subscription_reward' THEN 'income.subscription_rewards' WHEN 'admin_adjustment' THEN 'income.manual_token_credits'
      ELSE 'income.trip_loyalty' END,
    CASE WHEN w.type='subscription_payment' THEN 'subscriptions' ELSE 'promotions' END,
    (CASE WHEN w.type='subscription_payment' THEN -w.amount ELSE w.amount END)*w.rate,
    CASE WHEN w.type='subscription_payment' THEN -w.amount ELSE w.amount END
    FROM wallet w WHERE w.type IN ('subscription_payment','subscription_reward','admin_adjustment')
      OR (w.type='loyalty_reward' AND w."relatedEntityType" IN ('trip_loyalty_base','trip_loyalty_bonus','booking'))
  UNION ALL SELECT 'income.referral_rewards','referral',"rewardAmount",NULL FROM referral_rewards
    WHERE "sourceCurrency"='CDF' AND "createdAt">=$1 AND "createdAt"<$2
  UNION ALL SELECT 'income.referral_rewards','referral',-"rewardAmount",NULL FROM referral_rewards
    WHERE "sourceCurrency"='CDF' AND status='reversed' AND "reversedAt">=$1 AND "reversedAt"<$2
  UNION ALL SELECT 'income.referral_rewards','referral',l."amountTokens"*coalesce(NULLIF(r."sourceMoneyPerToken",0),${rate('l."createdAt"')}),NULL
    FROM referral_ledger_entries l LEFT JOIN referral_rewards r ON r.id=l."rewardId"
    WHERE l.type='attribution_bonus' AND l."createdAt">=$1 AND l."createdAt"<$2
  UNION ALL SELECT 'income.financing_fees',CASE WHEN "policyVersion"='zwanga-pro-v1' THEN 'pro' ELSE 'asset_credit' END,
      "amountMinor"::numeric*"creditFeeMinor"/"principalMinor"/100,NULL
    FROM entries WHERE kind<>'discount' AND "creditFeeMinor">0 AND "principalMinor">0
  UNION ALL SELECT 'income.early_settlement_discounts','pro',"amountMinor"::numeric/100,NULL FROM entries WHERE kind='discount'
)
SELECT id,segment,round(sum(amount),2)::text AS amount,count(*)::text AS count,sum(tokens)::text AS tokens
FROM events GROUP BY id,segment`;

// Deduplication is global up to the cutoff, NOT within the requested range. An earlier
// successful payment outside the selected period must still exclude a later duplicate.
export const PAYMENTS_SQL = `WITH ranked AS (
  SELECT p.*,CASE WHEN purpose='trip_booking' AND nullif("relatedEntityId",'') IS NOT NULL THEN
    row_number() OVER(PARTITION BY purpose,"relatedEntityId" ORDER BY "paidAt",id) ELSE 1 END AS ordinal
  FROM payment_transactions p WHERE status='succeeded' AND "paidAt"<$2
), period AS (SELECT * FROM ranked WHERE "paidAt">=$1), mapped AS (
  SELECT *,CASE purpose WHEN 'trip_booking' THEN 'cash.in.trips' WHEN 'wallet_top_up' THEN 'cash.in.token_purchases'
    WHEN 'subscription_pro' THEN 'cash.in.subscriptions' WHEN 'driver_payout' THEN 'cash.out.driver_payouts'
    WHEN 'referral_payout' THEN 'cash.out.referral_payouts' WHEN 'wallet_payout' THEN 'cash.out.token_withdrawals'
    WHEN 'admin_payout' THEN 'cash.out.admin_payouts' ELSE 'cash.in.other' END AS line,
    CASE purpose WHEN 'trip_booking' THEN 'trips' WHEN 'driver_payout' THEN 'trips' WHEN 'wallet_top_up' THEN 'tokens'
    WHEN 'wallet_payout' THEN 'tokens' WHEN 'subscription_pro' THEN 'subscriptions' WHEN 'referral_payout' THEN 'referral' ELSE 'other' END AS segment
  FROM period WHERE ordinal=1
), events AS (
  SELECT line AS id,segment,amount,currency FROM mapped
  UNION ALL SELECT 'cash.out.refunds','other',amount,currency FROM pawapay_refunds
    WHERE status='completed' AND "completedAt">=$1 AND "completedAt"<$2
  UNION ALL SELECT CASE WHEN kind='funding' THEN 'cash.out.services_funding' ELSE 'cash.in.services_declared' END,
    'pro',"amountMinor"::numeric/100,currency FROM pro_service_ledger
    WHERE "createdAt">=$1 AND "createdAt"<$2 AND kind IN ('deposit','repayment','funding')
), result AS (
  SELECT 'line' AS kind,id,segment,currency,round(sum(amount),2)::text AS amount,count(*)::text AS count FROM events GROUP BY id,segment,currency
  UNION ALL SELECT 'check','DUPLICATE_TRIP_PAYMENTS','other',currency,round(sum(amount),2)::text,count(*)::text
    FROM period WHERE ordinal>1 GROUP BY currency
  UNION ALL SELECT 'check','UNCLASSIFIED_PURPOSES','other',currency,round(sum(amount),2)::text,count(*)::text
    FROM mapped WHERE purpose NOT IN ('generic','trip_booking','wallet_top_up','subscription_pro','driver_payout','referral_payout','wallet_payout','admin_payout') GROUP BY currency
)
SELECT * FROM result`;

/** $1 exclusive cutoff, $2 balance token rate, $3 current-day flag. */
export const POSITION_SQL = `WITH wallet AS (
  SELECT sum(amount) AS total,sum(coalesce("withdrawableAmount",0)) AS purchased FROM wallet_ledger_entries
  WHERE "accountType"='points' AND "createdAt"<$1
), retained AS (
  SELECT coalesce(sum(e."amountMinor"),0)::numeric/100 AS amount FROM asset_credit_entries e
    JOIN asset_credits c ON c.id=e."creditId" WHERE e."createdAt"<$1 AND c."policyVersion"<>'zwanga-pro-v1'
    AND (e.kind='trip_earning' OR (e.kind='reversal' AND e."sourceKey" LIKE 'trip_earning:%'))
), journals AS (SELECT * FROM pro_credit_journals WHERE currency='CDF' AND "createdAt"<$1), journal_balances AS (
  SELECT coalesce(sum(CASE WHEN "debitAccount"='driver_payable' THEN "amountMinor" ELSE 0 END
    -CASE WHEN "creditAccount"='driver_payable' THEN "amountMinor" ELSE 0 END),0)::numeric/100 AS retained FROM journals
), credit_paid AS (
  SELECT "creditId",sum("amountMinor") AS amount FROM asset_credit_entries WHERE "createdAt"<$1 GROUP BY "creditId"
), penalty_paid AS (
  SELECT "relatedEntityId",-sum(amount) AS tokens FROM wallet_ledger_entries
  WHERE type='cash_penalty' AND "accountType"='points' AND "relatedEntityType"='cash_exception_trip' AND "createdAt"<$1 GROUP BY "relatedEntityId"
), service_balances AS (
  SELECT "caseId",sum(CASE WHEN kind='funding' THEN "amountMinor" WHEN kind='repayment' THEN -"amountMinor" ELSE 0 END) AS amount
  FROM pro_service_ledger WHERE currency='CDF' AND "createdAt"<$1 GROUP BY "caseId"
), result(id,amount,tokens) AS (
  SELECT 'position.tokens_purchased',coalesce(purchased,0)*$2,coalesce(purchased,0) FROM wallet
  UNION ALL SELECT 'position.tokens_other',coalesce(total-purchased,0)*$2,coalesce(total-purchased,0) FROM wallet
  UNION ALL SELECT 'position.driver_earnings',
    CASE WHEN EXISTS(SELECT 1 FROM driver_earnings WHERE status='cancelled' AND "createdAt"<$1 AND "updatedAt">=$1) THEN NULL ELSE
      coalesce((SELECT sum("netAmount") FROM driver_earnings WHERE status<>'cancelled' AND currency='CDF' AND "createdAt"<$1),0)
      -(SELECT amount FROM retained)-(SELECT retained FROM journal_balances)
      -coalesce((SELECT sum(amount) FROM payment_transactions WHERE purpose='driver_payout' AND status='succeeded' AND currency='CDF' AND "paidAt"<$1),0) END,NULL
  UNION ALL SELECT 'position.referral_balances',coalesce(sum("amountTokens"),0)*10,coalesce(sum("amountTokens"),0)
    FROM referral_ledger_entries WHERE bucket IN ('pending','available','reserved') AND "createdAt"<$1
  UNION ALL SELECT 'position.pro_deposits',coalesce(sum(
    CASE WHEN "creditAccount" IN ('deposit_liability','prepayment_liability') THEN "amountMinor" ELSE 0 END
    -CASE WHEN "debitAccount" IN ('deposit_liability','prepayment_liability') THEN "amountMinor" ELSE 0 END),0)::numeric/100,NULL FROM journals
  UNION ALL SELECT 'position.supplier_payable',coalesce(sum(CASE WHEN "creditAccount"='supplier_payable' THEN "amountMinor" ELSE 0 END
    -CASE WHEN "debitAccount"='supplier_payable' THEN "amountMinor" ELSE 0 END),0)::numeric/100,NULL FROM journals
  UNION ALL SELECT 'position.credit_outstanding',CASE WHEN EXISTS(
    SELECT 1 FROM asset_credits WHERE status='cancelled' AND "activatedAt"<$1 AND NOT $3::boolean
  ) THEN NULL ELSE coalesce(sum(greatest(0,c."principalMinor"-coalesce(p.amount,0))),0)::numeric/100 END,NULL
    FROM asset_credits c LEFT JOIN credit_paid p ON p."creditId"=c.id WHERE c."activatedAt"<$1 AND c.status NOT IN ('declined','cancelled')
  UNION ALL SELECT 'position.cash_penalty_debts',coalesce(sum(greatest(0,e."penaltyAmount"-coalesce(p.tokens,0)*e."moneyPerToken")),0),NULL
    FROM driver_cash_exception_trips e LEFT JOIN penalty_paid p ON p."relatedEntityId"=e."tripId" WHERE e."confirmedAt"<$1
  UNION ALL SELECT 'position.services_advances',coalesce(sum(greatest(0,amount)),0)::numeric/100,NULL FROM service_balances
)
SELECT id,round(amount,2)::text AS amount,tokens::text FROM result`;

export const CURRENT_CASH_DEBT_SQL = `SELECT coalesce(sum(c."debtTokens"*c."moneyPerToken"),0)::text AS amount
FROM cash_commissions c JOIN bookings b ON b.id=c."bookingId" WHERE c.state='captured'`;

/** $1 start, $2 cutoff, $3 captured now. Counts only, never identifiers/PII. */
export const QUALITY_SQL = `
SELECT 'PENDING_PAYMENTS' AS code,count(*)::text AS count FROM payment_transactions
 WHERE status IN ('pending','initiated') AND "createdAt">=$1 AND "createdAt"<$2
UNION ALL SELECT 'STALE_PENDING_PAYMENTS',count(*)::text FROM payment_transactions
 WHERE status IN ('pending','initiated') AND "createdAt">=$1 AND "createdAt"<$2 AND "createdAt"<$3::timestamptz-interval '24 hours'
UNION ALL SELECT 'PAYOUTS_IN_FLIGHT',count(*)::text FROM payment_transactions
 WHERE status IN ('pending','initiated') AND purpose IN ('driver_payout','wallet_payout','referral_payout','admin_payout') AND "createdAt"<$2
UNION ALL SELECT 'TOP_UP_WITHOUT_TOKENS',count(*)::text FROM payment_transactions p
 WHERE p.status='succeeded' AND p.purpose='wallet_top_up' AND p."paidAt">=$1 AND p."paidAt"<$2
 AND NOT EXISTS(SELECT 1 FROM wallet_ledger_entries w WHERE w."paymentTransactionId"=p.id AND w.type='top_up')
UNION ALL SELECT 'LEGACY_TOKEN_ORIGIN',count(*)::text FROM wallet_ledger_entries
 WHERE "accountType"='points' AND "withdrawableAmount" IS NULL AND "createdAt"<$2
UNION ALL SELECT 'DECLARED_SERVICE_ENTRIES',count(*)::text FROM pro_service_ledger WHERE "createdAt">=$1 AND "createdAt"<$2
UNION ALL SELECT 'PRO_MARGINS_EXCLUDED',count(*)::text FROM asset_credits WHERE "policyVersion"='zwanga-pro-v1' AND "activatedAt">=$1 AND "activatedAt"<$2
UNION ALL SELECT 'MISSING_PAYMENT_DATE',count(*)::text FROM payment_transactions WHERE status='succeeded' AND "paidAt" IS NULL AND "createdAt"<$2
UNION ALL SELECT 'CANCELLED_EARNINGS',count(*)::text FROM driver_earnings WHERE status='cancelled' AND "createdAt">=$1 AND "createdAt"<$2
UNION ALL SELECT 'FOREIGN_EARNINGS',count(*)::text FROM driver_earnings WHERE currency<>'CDF' AND "createdAt">=$1 AND "createdAt"<$2
`;
export const WALLET_MISMATCH_SQL = `WITH balances AS (
  SELECT "accountId",sum(amount) AS balance FROM wallet_ledger_entries GROUP BY "accountId"
) SELECT count(*)::text AS count FROM wallet_accounts a LEFT JOIN balances b ON b."accountId"=a.id
WHERE a.type='points' AND a.balance<>coalesce(b.balance,0)`;
