import { BadRequestException } from '@nestjs/common';
import {
  DOCUMENT_PACK_CODES,
  DocumentPackCode,
  DocumentPackConfig,
} from './document-pack.types';
import { DOCUMENT_OPTIONS } from './pro-service.types';

const round = (n: bigint, d: bigint) => Number((n * 2n + d) / (d * 2n));
type Bounds = { min: bigint; max: bigint };

// Keep exact currency numerators until the final rounding. A document can have
// several mandatory lines in one tariff (e.g. inspection + bank fees).
function documentBounds(
  config: DocumentPackConfig,
  vehicleType?: DocumentPackCode,
): Map<string, Bounds> {
  if (
    vehicleType !== undefined &&
    (!DOCUMENT_PACK_CODES.includes(vehicleType) ||
      !config.packs.some((pack) => pack.code === vehicleType && pack.enabled))
  )
    throw new BadRequestException(
      'Tarif indisponible pour ce type de véhicule.',
    );
  const bounds = new Map<string, Bounds>();
  const fx = BigInt(config.exchangeRateMinor);
  for (const pack of config.packs.filter(
    (item) => item.enabled && (!vehicleType || item.code === vehicleType),
  )) {
    const sums = new Map<string, bigint>();
    for (const line of pack.lines) {
      const amount =
        BigInt(line.amountMinor) * (line.currency === 'USD' ? fx : 100n);
      sums.set(line.code, (sums.get(line.code) ?? 0n) + amount);
    }
    for (const [code, amount] of sums) {
      const previous = bounds.get(code);
      bounds.set(code, {
        min: previous && previous.min < amount ? previous.min : amount,
        max: previous && previous.max > amount ? previous.max : amount,
      });
    }
  }
  return bounds;
}

function range(bounds: Bounds, denominator: bigint) {
  return {
    minMinor: round(bounds.min, denominator),
    maxMinor: round(bounds.max, denominator),
  };
}

export function documentPriceRanges(
  config: DocumentPackConfig,
  vehicleType?: DocumentPackCode,
) {
  const bounds = documentBounds(config, vehicleType);
  return {
    ...(vehicleType ? { vehicleType } : {}),
    version: config.version,
    indicative: true as const,
    currency: 'USD' as const,
    items: DOCUMENT_OPTIONS.map(([code, label]) => ({
      code,
      label,
      price: bounds.has(code)
        ? range(bounds.get(code)!, BigInt(config.exchangeRateMinor))
        : null,
    })),
  };
}

export function estimateSelectedDocuments(
  config: DocumentPackConfig,
  documents: string[],
  vehicleType?: DocumentPackCode,
) {
  if (
    !Array.isArray(documents) ||
    !documents.length ||
    documents.length > DOCUMENT_OPTIONS.length ||
    new Set(documents).size !== documents.length ||
    documents.some(
      (code) => !DOCUMENT_OPTIONS.some(([known]) => known === code),
    )
  )
    throw new BadRequestException('Sélection de documents invalide.');
  const bounds = documentBounds(config, vehicleType);
  const missingCodes = documents.filter((code) => !bounds.has(code));
  const pricedCodes = documents.filter((code) => bounds.has(code));
  const capital = pricedCodes.reduce(
    (sum, code) => {
      const item = bounds.get(code)!;
      return { min: sum.min + item.min, max: sum.max + item.max };
    },
    { min: 0n, max: 0n },
  );
  const fx = BigInt(config.exchangeRateMinor);
  // Same dossier, credit and tax rules as existing indicative 12-month packs.
  const total = (n: bigint) => {
    const fees = n * BigInt(config.dossierRateBps + config.creditRateBps);
    return n * 100000000n + fees * 10000n + fees * BigInt(config.taxRateBps);
  };
  const financed = range(
    { min: total(capital.min), max: total(capital.max) },
    fx * 100000000n,
  );
  if (financed.maxMinor > 1_000_000_000)
    throw new BadRequestException('Estimation hors limites.');
  return {
    ...(vehicleType ? { vehicleType } : {}),
    version: config.version,
    indicative: true as const,
    currency: 'USD' as const,
    months: 12 as const,
    documents: [...documents].sort(),
    // Same configuration snapshot as the total: no second catalogue read/race.
    items: [...documents].sort().map(code => ({
      code,
      label: DOCUMENT_OPTIONS.find(([known]) => known === code)![1],
      price: bounds.has(code) ? range(bounds.get(code)!, fx) : null,
    })),
    complete: missingCodes.length === 0,
    missingCodes,
    // Missing prices are NOT zero: no total is advertised until all are priced.
    knownDocuments: pricedCodes.length ? range(capital, fx) : null,
    financedTotal: missingCodes.length ? null : financed,
  };
}
