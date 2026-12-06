export type Segment =
  | 'trips'
  | 'subscriptions'
  | 'tokens'
  | 'referral'
  | 'promotions'
  | 'asset_credit'
  | 'pro'
  | 'other';
export type Source =
  | 'payments'
  | 'tokens'
  | 'subscriptions'
  | 'referrals'
  | 'credits'
  | 'pro'
  | 'trips'
  | 'bookings';
export type Nature = 'positive' | 'negative' | 'neutral';
export interface StatementLine {
  id: string;
  label: string;
  definition: string;
  current: number | null;
  previous: number | null;
  nature: Nature;
  segment?: Segment | null;
  source?: Source;
  count?: number;
  tokens?: { current: number | null; previous: number | null };
}
export interface StatementSection {
  id: string;
  label: string;
  lines: StatementLine[];
  total: StatementLine;
}
export interface Statement {
  id: 'income' | 'cashFlow' | 'position';
  title: string;
  subtitle: string;
  sections: StatementSection[];
  result: StatementLine | null;
}
export interface StatementCheck {
  code: string;
  severity: 'info' | 'warning';
  message: string;
  count?: number;
  amount?: number;
  currency?: string;
}
export interface Period {
  from: string;
  to: string;
  start: Date;
  end: Date;
  today: boolean;
}
export interface FinancialStatements {
  period: { from: string; to: string; timezone: string };
  comparison: { from: string; to: string } | null;
  currency: 'CDF';
  generatedAt: string;
  tokenValueCdf: number;
  statements: { income: Statement; cashFlow: Statement; position: Statement };
  segments: Array<
    { id: Segment; label: string } & Record<
      'revenue' | 'expenses' | 'result' | 'cashIn' | 'cashOut',
      { current: number; previous: number | null }
    >
  >;
  otherCurrencies: Array<{
    currency: string;
    cashIn: number;
    cashOut: number;
    count: number;
  }>;
  checks: StatementCheck[];
}
export interface Measure {
  amount: number | null;
  count: number;
  tokens?: number;
}
export interface PeriodMeasures {
  values: Record<string, Measure>;
  allocations: Array<{ id: string; segment: Segment; amount: number }>;
  otherCurrencies: FinancialStatements['otherCurrencies'];
  checks: StatementCheck[];
}
