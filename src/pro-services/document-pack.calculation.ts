import { BadRequestException, ConflictException } from '@nestjs/common';
import { DOCUMENT_OPTIONS } from './pro-service.types';
import { DOCUMENT_PACK_CODES, DocumentPackConfig, DocumentPackEstimate, DocumentPackSelection } from './document-pack.types';

const limit = 1_000_000_000;
const round = (n: bigint, d: bigint) => Number((n * 2n + d) / (d * 2n));
export function validateDocumentPacks(config: DocumentPackConfig) {
  const integer = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;
  const text = (s: string, min: number, max: number) => typeof s === 'string' && s.trim().length >= min && s.length <= max;
  if (!integer(config.version, 1, 1_000_000) || !integer(config.exchangeRateMinor, 100, 100_000_000) ||
      ![config.dossierRateBps, config.creditRateBps, config.taxRateBps].every(n => integer(n, 0, 10000)) ||
      !Array.isArray(config.packs) || config.packs.length !== 4 || new Set(config.packs.map(p => p.code)).size !== 4)
    throw new BadRequestException('Configuration des packs invalide.');
  for (const pack of config.packs) {
    if (!DOCUMENT_PACK_CODES.includes(pack.code) || !text(pack.name, 2, 80) || typeof pack.enabled !== 'boolean' ||
        !Array.isArray(pack.lines) || !pack.lines.length || pack.lines.length > 20)
      throw new BadRequestException('Pack invalide.');
    for (const line of pack.lines) {
      if (!DOCUMENT_OPTIONS.some(([code]) => code === line.code) || !text(line.label, 2, 100) || !text(line.note, 0, 300) ||
          !integer(line.amountMinor, 0, limit) || !['USD', 'CDF'].includes(line.currency) || typeof line.annual !== 'boolean')
        throw new BadRequestException('Ligne de pack invalide.');
    }
    calculateDocumentPack(config, pack.code);
  }
}

export function calculateDocumentPack(config: DocumentPackConfig, code: string): DocumentPackEstimate {
  const pack = config.packs.find(p => p.code === code);
  if (!pack) throw new BadRequestException('Pack inconnu.');
  const fx = BigInt(config.exchangeRateMinor);
  const capital = pack.lines.reduce((sum, line) => sum + BigInt(line.amountMinor) * (line.currency === 'USD' ? fx : 100n), 0n);
  const dossier = capital * BigInt(config.dossierRateBps);
  const credit = capital * BigInt(config.creditRateBps);
  const tax = (dossier + credit) * BigInt(config.taxRateBps);
  const totalMinor = round(capital * 100000000n + (dossier + credit) * 10000n + tax, fx * 100000000n);
  if (totalMinor < 12 || totalMinor > limit) throw new BadRequestException('Montant du pack hors limites.');
  const capitalMinor = round(capital, fx), dossierFeeMinor = round(dossier, fx * 10000n);
  const creditFeeMinor = round(credit, fx * 10000n), taxMinor = round(tax, fx * 100000000n);
  const monthly = Math.min(round(BigInt(totalMinor), 12n), Math.floor((totalMinor - 1) / 11));
  return {
    code: pack.code, name: pack.name, version: config.version, indicative: true, currency: 'USD', months: 12,
    documents: pack.lines.map(({ code, label, note }) => ({ code, label, note })),
    capitalMinor, dossierFeeMinor, creditFeeMinor, taxMinor,
    roundingMinor: totalMinor - capitalMinor - dossierFeeMinor - creditFeeMinor - taxMinor,
    totalMinor, installments: [...Array<number>(11).fill(monthly), totalMinor - monthly * 11],
    dossierRateBps: config.dossierRateBps, creditRateBps: config.creditRateBps,
    taxRateBps: config.taxRateBps, exchangeRateMinor: config.exchangeRateMinor,
  };
}

export function selectDocumentPack(config: DocumentPackConfig, selection: DocumentPackSelection, documents: string[]) {
  if (selection.version !== config.version || !config.packs.some(p => p.code === selection.code && p.enabled))
    throw new ConflictException({ code: 'DOCUMENT_PACK_CHANGED', message: 'Ce pack a changé. Actualisez les estimations puis choisissez à nouveau votre pack.' });
  const estimate = calculateDocumentPack(config, selection.code);
  const expected = [...new Set(estimate.documents.map(d => d.code))].sort();
  if (JSON.stringify([...documents].sort()) !== JSON.stringify(expected))
    throw new BadRequestException('Les documents ne correspondent pas au pack. Choisissez à nouveau le pack ou une demande personnalisée.');
  return estimate;
}
