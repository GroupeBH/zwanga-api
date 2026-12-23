export const DOCUMENT_PACK_CODES = ['moto', 'private-car', 'taxi', 'minibus'] as const;
export type DocumentPackCode = typeof DOCUMENT_PACK_CODES[number];
export interface DocumentPackSelection { code: DocumentPackCode; version: number }
export interface DocumentPackLine {
  code: string;
  label: string;
  amountMinor: number;
  currency: 'USD' | 'CDF';
  annual: boolean;
  note: string;
}
export interface DocumentPack {
  code: DocumentPackCode;
  name: string;
  enabled: boolean;
  lines: DocumentPackLine[];
}
export interface DocumentPackConfig {
  version: number;
  // CDF hundredths per USD; never a live exchange-rate promise.
  exchangeRateMinor: number;
  dossierRateBps: number;
  creditRateBps: number;
  taxRateBps: number;
  packs: DocumentPack[];
}
export interface DocumentPackEstimate extends DocumentPackSelection {
  name: string;
  indicative: true;
  currency: 'USD';
  months: 12;
  documents: { code: string; label: string; note: string }[];
  capitalMinor: number;
  dossierFeeMinor: number;
  creditFeeMinor: number;
  taxMinor: number;
  roundingMinor: number;
  totalMinor: number;
  installments: number[];
  dossierRateBps: number;
  creditRateBps: number;
  taxRateBps: number;
  exchangeRateMinor: number;
}
