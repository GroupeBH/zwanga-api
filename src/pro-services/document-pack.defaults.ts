import type { DocumentPackConfig, DocumentPackLine } from './document-pack.types';

// Workbook supplied 2026-12-10. Scenario costs, NOT official tariffs or an accepted quote.
export function defaultDocumentPacks(): DocumentPackConfig {
  const line = (code: string, label: string, amountMinor: number, annual: boolean,
    note = 'Tarif estimatif, à confirmer au devis.', currency: 'USD' | 'CDF' = 'USD'): DocumentPackLine =>
    ({ code, label, amountMinor, currency, annual, note });
  const packs = [
    { code: 'moto' as const, name: 'Moto', insurance: 11600, permit: 3850, control: 3000, vignette: 1400, transport: 2000, parking: 0 },
    { code: 'private-car' as const, name: 'Voiture privée', insurance: 16240, permit: 7150, control: 6528, vignette: 7000, transport: 0, parking: 0 },
    { code: 'taxi' as const, name: 'Taxi', insurance: 17400, permit: 7150, control: 6528, vignette: 7000, transport: 2500, parking: 2000 },
    { code: 'minibus' as const, name: 'Minibus', insurance: 31900, permit: 9900, control: 7556, vignette: 7000, transport: 4250, parking: 3000 },
  ].map(p => ({ code: p.code, name: p.name, enabled: true, lines: [
    line('assurance-auto', 'Assurance RC', p.insurance, true, 'Prime TTC estimée ; assureur et couverture à confirmer.'),
    line('nouveau-permis', 'Permis de conduire', p.permit, false),
    line('controle-technique', 'Contrôle technique', p.control, true),
    line('controle-technique', 'Frais bancaires du contrôle', 1400000, true, 'Hypothèse : 14 000 FC.', 'CDF'),
    line('vignette-annuelle', 'Vignette annuelle', p.vignette, true),
    line('plaque-immatriculation', 'Première immatriculation', 12800, false,
      p.code === 'moto' ? 'Applicabilité à la moto et tarif à confirmer.' : 'Première immatriculation uniquement ; pièces à confirmer.'),
    ...(p.transport ? [line('autorisation-transport', 'Autorisation de transport', p.transport, true)] : []),
    ...(p.code === 'moto' ? [
      line('autocollant-hvk', 'Autocollant d’identification', 8000000, true, 'Hypothèse : 80 000 FC.', 'CDF'),
      line('fiche-enregistrement', 'Fiche d’enregistrement', 1500000, true, 'Hypothèse : 15 000 FC.', 'CDF'),
    ] : []),
    ...(p.parking ? [line('taxe-stationnement', 'Taxe de stationnement', p.parking, true)] : []),
  ] }));
  return { version: 1, exchangeRateMinor: 230000, dossierRateBps: 1000, creditRateBps: 2500, taxRateBps: 1600, packs };
}
