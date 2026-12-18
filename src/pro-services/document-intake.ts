import { BadRequestException, ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ProServiceEvent, ProServiceCase } from './pro-service.entities';
import { checkContractConfig, contractDay, contractPreview } from './document-contract';
import { normalizeServiceApplication } from './document-case.policy';
import { validateQuote } from './pro-service.policy';
import { documentPriceRanges } from './document-pricing';
import { DocumentPackConfig } from './document-pack.types';
import type { IntakePublicationDto, IntakePreviewDto } from './document-intake.dto';
import type { ServiceQuote } from './pro-service.types';

export type Publication = IntakePublicationDto & { validatedBy: string; validatedAt: string;
  prices: { vehicle: string; code: string; amountMinor: number; pieces: string[]; source: 'catalogue' | 'custom' }[] };
export type Appointment = { id: string; address: string; startsAt: string; state: 'proposed' | 'confirmed' | 'reschedule' };
export const publicationAction = 'document_intake_published';

export async function currentPublication(manager: EntityManager): Promise<Publication | undefined> {
  const row = await manager.findOne(ProServiceEvent, { where: { action: publicationAction }, order: { createdAt: 'DESC', id: 'DESC' } });
  return row?.detail.publication as Publication | undefined;
}

const valid = (s: string) => !!s.trim() && s === s.trim() && !/[\[\]\p{Cc}\p{Cf}]/u.test(s);
export function publishPrices(config: DocumentPackConfig, dto: IntakePublicationDto, actor: string): Publication {
  if (dto.catalogueVersion !== config.version) throw new ConflictException('Le catalogue a changé. Actualisez les tarifs.');
  checkContractConfig(dto.config, dto.text, []);
  if (dto.legalValidated !== true || dto.text.trim().length < 50 || !valid(dto.version) || !valid(dto.city) ||
      !valid(dto.validationReference) || dto.repaymentInstructions.trim().length < 10 || /[\[\]]/.test(dto.repaymentInstructions))
    throw new BadRequestException('Complétez les conditions et les modalités validées.');
  const seen = new Set<string>(), pieces = new Map<string, Set<string>>();
  const prices = dto.documents.map(row => {
    const key = row.vehicle + '/' + row.code;
    if (seen.has(key) || !row.pieces.every(valid)) throw new BadRequestException('Revoyez les doublons et les pièces requises.');
    seen.add(key);
    const required = pieces.get(row.vehicle) ?? new Set<string>();
    row.pieces.forEach(piece => required.add(piece));
    if (required.size > 10) throw new BadRequestException('Dix types de pièces par véhicule au maximum.');
    pieces.set(row.vehicle, required);
    const source = row.priceMinor === undefined ? 'catalogue' as const : 'custom' as const;
    const price = source === 'custom' ? row.priceMinor :
      documentPriceRanges(config, row.vehicle).items.find(line => line.code === row.code)?.price?.minMinor;
    if (!price || price < 1) throw new BadRequestException('Chaque document publié nécessite un prix positif et vérifié.');
    return { vehicle: row.vehicle, code: row.code, amountMinor: price, pieces: row.pieces, source };
  });
  return { ...dto, prices, validatedBy: actor, validatedAt: new Date().toISOString() };
}

export function publicIntake(p: Publication) {
  const { dossierRateBps, creditRateBps, taxRateBps } = p.config;
  return { version: p.version, prices: p.prices, city: p.city, repaymentInstructions: p.repaymentInstructions,
    validityDays: p.validityDays, dossierRateBps, creditRateBps, taxRateBps };
}

export function prepareIntake(p: Publication | undefined, ownerId: string, dto: IntakePreviewDto, now = new Date(), source?: ProServiceCase) {
  if (!p?.enabled || p.version !== dto.version)
    throw new ConflictException({ code: 'DOCUMENT_PRICES_CHANGED',
      message: 'La version publiée a changé. Rechargez les conditions et signez la nouvelle version.' });
  const application = normalizeServiceApplication('documents', dto.application, dto.contactConsent);
  if (application.documentPack || !application.documentVehicleType || !valid(application.phone))
    throw new BadRequestException('Choisissez le véhicule et les documents à financer.');
  const lines = application.documents.map(code => {
    const price = p.prices.find(row => row.code === code && row.vehicle === application.documentVehicleType);
    if (!price) throw new ConflictException('Tarif non publié pour ce véhicule et ce document.');
    return price;
  });
  const requiredPieces = [...new Set(lines.flatMap(line => line.pieces))];
  const documents = lines.map(({ code, amountMinor }) => ({ code, amountMinor }));
  const base = documents.reduce((sum, line) => sum + line.amountMinor, 0);
  if (base > 1_000_000_000) throw new BadRequestException('Montant hors limites.');
  const rate = (n: number, bps: number) => Math.floor((n * bps + 5000) / 10000);
  const fees = rate(base, p.config.dossierRateBps) + rate(base, p.config.creditRateBps);
  const feesMinor = fees + rate(fees, p.config.taxRateBps);
  const totalMinor = base + feesMinor;
  if (totalMinor < 12 || totalMinor > 1_000_000_000) throw new BadRequestException('Montant incompatible avec 12 mensualités.');
  const today = contractDay(now);
  const [year, month, date] = today.split('-').map(Number);
  const validUntil = new Date(Date.UTC(year, month - 1, date + p.validityDays, 22, 59, 59)).toISOString();
  const installments = Array.from({ length: 12 }, (_, i) => {
    const last = new Date(Date.UTC(year, month + i + 1, 0)).getUTCDate();
    return { dueDate: new Date(Date.UTC(year, month + i, Math.min(date, last), 12)).toISOString(),
      amountMinor: Math.floor(totalMinor / 12) + (i < totalMinor % 12 ? 1 : 0) };
  });
  const quote: ServiceQuote = {
    version: source && dto.revision?.mode === 'full' ? (source.quote?.version ?? 0) + 1 : 1, currency: 'USD', totalMinor, depositMinor: 0, validUntil, installments, retainedDocuments: [],
    providerName: 'BISOTECH GIE · Zwanga', description: 'Démarches et paiement des frais officiels des documents sélectionnés.',
    repaymentInstructions: p.repaymentInstructions, costBreakdown: { documents, feesMinor },
    contractOffer: { termsVersion: p.version, expectedUpdatedAt: now.toISOString(), city: p.city, requiredPieces },
    terms: { version: p.version, text: p.text, documentContract: p.config, validatedBy: p.validatedBy,
      validatedAt: p.validatedAt, validationReference: p.validationReference, custodyCodes: [] },
  };
  validateQuote(quote, now.getTime());
  if (source && dto.revision) {
    const action = { full: 'Modification', add_documents: 'Complément', renewal: 'Renouvellement' }[dto.revision.mode];
    quote.description += ' ' + action + ' du dossier ' + source.id + '.';
    if (dto.revision.mode === 'full' && source.quote)
      quote.description += ' Cette signature remplace la version ' + source.quote.version + ' et son éventuel rendez-vous.';
  }
  const item = Object.assign(new ProServiceCase(), { id: dto.submissionKey, ownerId, application, quote });
  const preview = contractPreview(item, dto.profile, true);
  // The administrative record must display the vehicle actually signed for.
  application.vehicleDescription = dto.profile.vehicle;
  application.plate = dto.profile.plate;
  return { application, quote, preview, requiredPieces };
}
