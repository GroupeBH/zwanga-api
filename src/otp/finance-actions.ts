export const FINANCE_ACTIONS = [
  'direct_payout',
  'pawapay_refund',
  'pawapay_refund_retry',
  'driver_payout_retry',
  'referral_withdrawal_retry',
  'wallet_adjustment',
  'field_performance_bonus',
  'driver_payout_resolve',
  'driver_payout_close',
] as const;
export type FinanceAction = (typeof FINANCE_ACTIONS)[number];
