import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { validateSync } from 'class-validator';
import { DocumentContractConfigDto, DocumentContractProfileDto, DocumentContractOfferDto } from './document-contract.dto';
import { DOCUMENT_OPTIONS, ServiceQuote } from './pro-service.types';
import type { ProServiceCase } from './pro-service.entities';
import { validateDocumentQuoteDetails } from './document-quote.details';

type Section = { title: string; body: string };
export interface DocumentContract {
  sections: Section[];
  digest: string;
  approvedAt: string;
  verified?: { signedOn: string; verifiedAt: string };
}

const fieldsValid = (value: object) => !validateSync(value, { whitelist: true, forbidNonWhitelisted: true }).length;
const clean = (value: string) => value === value.trim() && !/[\[\]\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const noBlanks = (value: string) => !/[\[\]]|_{3,}|\{\{/.test(value);
const textsValid = (object: object) => Object.values(object).every(value => typeof value !== 'string' || clean(value));
const amount = (value: number) => (value / 100).toFixed(2).replace('.', ',');
const day = (date: string) => date.slice(0, 10).split('-').reverse().join('/');
export const contractDay = (time: Date) => new Date(time.getTime() + 3600000).toISOString().slice(0, 10);
const rate = (base: number, bps: number) => Math.floor((base * bps + 5000) / 10000);

export function checkContractConfig(config: DocumentContractConfigDto, text: string, custody: string[]) {
  if (!fieldsValid(Object.assign(new DocumentContractConfigDto(), config)) || !textsValid(config) ||
      Object.values(config).some(value => typeof value === 'string' && !noBlanks(value)) ||
      !noBlanks(text) || custody.length)
    throw new BadRequestException('Complétez le modèle validé et désactivez toute garde d’originaux en garantie.');
}

export function checkContractOffer(item: ProServiceCase, quote: ServiceQuote, checkRevision = false) {
  const config = quote.terms?.documentContract, offer = quote.contractOffer;
  if (!config || !offer || offer.termsVersion !== quote.terms?.version || !item.ownerId ||
      (checkRevision && Date.parse(offer.expectedUpdatedAt) !== item.updatedAt.getTime()))
    throw new ConflictException('Actualisez le dossier, vérifiez le titulaire et la version du contrat.');
  if (!fieldsValid(Object.assign(new DocumentContractOfferDto(), offer)) || !clean(offer.city) ||
      !offer.requiredPieces.every(clean) || !quote.costBreakdown || !quote.repaymentInstructions ||
      !noBlanks(quote.description) || !noBlanks(quote.repaymentInstructions) || !clean(quote.providerName) ||
      !clean(item.application.fullName) || quote.retainedDocuments.length || !quote.installments.length)
    throw new BadRequestException('Vérifiez les pièces, les prix, les modalités, les échéances et l’absence de garantie.');
  validateDocumentQuoteDetails(quote, item.application.documents);
  const base = quote.costBreakdown.documents.reduce((sum, line) => sum + line.amountMinor, 0);
  const dossier = rate(base, config.dossierRateBps), credit = rate(base, config.creditRateBps);
  const tax = rate(dossier + credit, config.taxRateBps);
  if (dossier + credit + tax !== quote.costBreakdown.feesMinor)
    throw new BadRequestException('Les frais ne correspondent pas aux taux du contrat validé.');
  return { config, offer, base, dossier, credit, tax };
}

// Only the ordered text seen by both parties is hashed. JSONB may reorder object keys.
export function contractDigest(sections: Section[]) {
  return createHash('sha256').update(JSON.stringify(sections.map(s => [s.title, s.body]))).digest('hex');
}

export function contractPreview(item: ProServiceCase, profile: DocumentContractProfileDto, atCreation = false) {
  const q = item.quote!, app = item.application;
  const { config: c, offer, base, dossier, credit, tax } = checkContractOffer(item, q);
  if (!profile || !fieldsValid(Object.assign(new DocumentContractProfileDto(), profile)) || !textsValid(profile) ||
      profile.birthDate >= contractDay(new Date()) || profile.birthDate < '1900-01-01' ||
      (app.plate && profile.plate.toUpperCase() !== app.plate.toUpperCase()))
    throw new BadRequestException('Vérifiez vos informations d’identité, la date de naissance et le véhicule.');
  const money = (minor: number) => `${amount(minor)} ${q.currency}`;
  const sections: Section[] = [];
  const add = (title: string, ...parts: string[]) => sections.push({ title, body: parts.join('\n') });
  const types = { moto: 'Moto ou tricycle', 'private-car': 'Voiture privée', taxi: 'Taxi', minibus: 'Minibus' };
  const vehicleType = app.documentVehicleType ?? app.documentPack?.code;
  const expires = new Date(Date.parse(q.validUntil) + 3600000).toISOString();
  add('Contrat de préfinancement des documents de bord',
    `N° ${item.id} / ${q.version} · ${offer.city} · Conditions ${q.terms!.version}`,
    `${atCreation ? 'Contrat à entériner au plus tard le' : 'Devis valable jusqu’au'} ${day(expires)} à ${expires.slice(11, 16)} (heure de Kinshasa).`);
  if (atCreation) add('Signature et rendez-vous',
    'Le demandeur signe dans l’application avec son nom complet et la mention « Lu et approuvé ».',
    'Le contrat prend effet après contrôle des originaux et signature des deux parties au rendez-vous avec Zwanga.');
  add('Parties', `BISOTECH GIE (Zwanga) · ${c.office}`,
    `RCCM ${c.rccm} · Identification nationale ${c.nationalId} · Impôt ${c.taxId}`,
    `Représenté par ${c.representative}, ${c.capacity}.`,
    `Conducteur · ${app.fullName} · Compte ${item.ownerId}`,
    `Naissance le ${day(profile.birthDate)} à ${profile.birthPlace} · ${profile.identityNumber
      ? `${profile.identityType} n° ${profile.identityNumber}` : `Pièce d’identité : ${profile.identityType}`}`,
    `Domicile · ${profile.address}`, `Téléphone ${app.phone} · Mobile Money ${profile.mobileMoney}`);
  add('Véhicule', `${vehicleType ? types[vehicleType] + ' · ' : ''}${profile.vehicle} · Usage ${profile.usage}`,
    `Châssis ${profile.chassis} · Plaque ${profile.plate}`);
  add('Documents demandés et prestations', ...q.costBreakdown!.documents.map(line =>
    `${DOCUMENT_OPTIONS.find(([code]) => code === line.code)![1]} · ${money(line.amountMinor)}`),
    `Prestataire · ${q.providerName}`, q.description);
  add('Décompte', `A. Documents · ${money(base)}`,
    `B. Dossier (${amount(c.dossierRateBps)} % de A) · ${money(dossier)}`,
    `C. Échelonnement (${amount(c.creditRateBps)} % de A) · ${money(credit)}`,
    `D. TVA (${amount(c.taxRateBps)} % de B + C) · ${money(tax)}`,
    `Total · ${money(q.totalMinor)}`, `Apport prévu · ${money(q.depositMinor)}`,
    `Solde en ${q.installments.length} échéance(s) · ${money(q.totalMinor - q.depositMinor)}`);
  add('Modalités de paiement', q.repaymentInstructions!);
  add('Conditions du contrat', q.terms!.text);
  add('Annexe 1 · Échéancier', ...q.installments.map((line, index) =>
    `${index + 1}. ${day(new Date(line.dueDate).toISOString())} · ${money(line.amountMinor)}`),
    `Total à échelonner · ${money(q.totalMinor - q.depositMinor)}`);
  add('Annexe 2 · Référence tarifaire', atCreation ?
    `Tarifs publiés par Zwanga · version ${q.terms!.version}. Les prix par document figurent dans le décompte des prestations.` : `Prix du devis n° ${q.version} détaillés dans la rubrique Documents demandés. Les estimations du catalogue ne s’appliquent pas.`);
  add('Annexe 3 · Pièces à fournir', ...offer.requiredPieces.map(piece => '• ' + piece));
  add('Signatures manuscrites', `Fait à ${offer.city}, le … / … / … · Explications demandées en ${profile.language}.`,
    'Chaque partie écrit « Lu et approuvé » puis signe son exemplaire et celui de l’autre partie.',
    `Pour Zwanga · ${c.representative} · Signature et sceau\n\n\n`, `Le conducteur · ${app.fullName}\n\n\n`);
  return { sections, digest: contractDigest(sections) };
}
