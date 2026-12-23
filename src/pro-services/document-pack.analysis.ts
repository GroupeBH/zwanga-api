import type { DocumentPackConfig } from './document-pack.types';

type Fraction = [bigint, bigint];
const add = ([a, b]: Fraction, [c, d]: Fraction): Fraction => [a * d + c * b, b * d];
const scale = ([a, b]: Fraction, n: bigint, d = 1n): Fraction => [a * n, b * d];
const rounded = ([a, b]: Fraction) => Number(a < 0n ? -((-a * 2n + b) / (b * 2n)) : (a * 2n + b) / (b * 2n));

/** Internal workbook sensitivity only; never used for invoices, loans or ledger entries. */
export function documentPackAnalysis(config: DocumentPackConfig) {
  return config.packs.map(pack => {
    const fx = BigInt(config.exchangeRateMinor);
    const capital: Fraction = [pack.lines.reduce((sum, line) => sum + BigInt(line.amountMinor) * (line.currency === 'USD' ? fx : 100n), 0n), fx];
    const gross = scale(capital, BigInt(config.dossierRateBps + config.creditRateBps), 10000n);
    const total = add(capital, add(gross, scale(gross, BigInt(config.taxRateBps), 10000n)));
    const net = (defaults: bigint) => [
      gross,
      scale(total, -defaults, 10000n),
      scale(capital, -1500n * 13n, 10000n * 24n), // 15% cost of capital, average outstanding 13/24
      scale(total, -(10000n - defaults) * 150n, 100000000n), // 1.5% collection fees
      scale(capital, -100n, 10000n), // 1% referral
      [-1600n, 1n] as Fraction, // USD 15 operations + USD 1 agent
    ].reduce(add, [0n, 1n] as Fraction);
    return { code: pack.code, netAt10PercentDefaultMinor: rounded(net(1000n)), netAt15PercentDefaultMinor: rounded(net(1500n)) };
  });
}
