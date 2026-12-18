import type { DocumentPackEstimate, DocumentPackSelection } from './document-pack.types';
export const SERVICE_CODES = [
  'documents',
  'vehicles',
  'equipment',
  'fleet',
] as const;
export type ServiceCode = (typeof SERVICE_CODES)[number];
export const CASE_STATES = [
  'submitted',
  'reviewing',
  'needs_info',
  'quoted',
  'accepted',
  'processing',
  'ready',
  'completed',
  'rejected',
  'cancelled',
] as const;
export type CaseState = (typeof CASE_STATES)[number];
export const DOCUMENT_OPTIONS = [
  ['nouveau-permis', 'Nouveau permis'],
  ['renouvellement-permis', 'Renouvellement du permis'],
  ['plaque-immatriculation', 'Immatriculation'],
  ['carte-rose', 'Carte rose'],
  ['mutation', 'Mutation'],
  ['attestation-perte', 'Attestation de perte'],
  ['vignette-annuelle', 'Vignette annuelle'],
  ['autocollant-hvk', 'Autocollant HVK (Hôtel de Ville de Kinshasa)'],
  ['controle-technique', 'Contrôle technique'],
  ['autorisation-transport', 'Autorisation de transport'],
  ['assurance-auto', 'Assurance automobile'],
  ['fiche-enregistrement', 'Fiche d’enregistrement'],
  ['taxe-stationnement', 'Taxe de stationnement'],
] as const;
export interface ServiceApplication {
  /** Server-created linkage; never accepted from application DTOs. */
  relatedDocumentCaseId?: string;
  documentVehicleType?: DocumentPackSelection['code'];
  documentPack?: DocumentPackSelection;
  /** Server snapshot only; never accepted from an application DTO. */
  documentPackEstimate?: DocumentPackEstimate;
  fullName: string;
  phone: string;
  vehicleDescription: string;
  plate?: string;
  documents: string[];
  description: string;
}
export interface ServiceTerms {
  documentContract?: import('./document-contract.dto').DocumentContractConfigDto;
  version: string;
  text: string;
  validationReference: string;
  custodyCodes: string[];
  validatedBy: string;
  validatedAt: string;
}
export interface ServiceQuote {
  intake?: { signedName: string; mention: string; signedAt: string; receipt: string; appointment?: import('./document-intake').Appointment };
  contractOffer?: import('./document-contract.dto').DocumentContractOfferDto;
  contract?: import('./document-contract').DocumentContract;
  costBreakdown?: { documents: { code: string; amountMinor: number }[]; feesMinor: number };
  repaymentInstructions?: string;
  version: number;
  currency: 'CDF' | 'USD';
  totalMinor: number;
  depositMinor: number;
  providerName: string;
  description: string;
  validUntil: string;
  installments: { dueDate: string; amountMinor: number }[];
  retainedDocuments: { code: string; label: string }[];
  terms: ServiceTerms | null;
}
export const SERVICE_SEEDS = [
  {
    code: 'documents',
    name: 'Documents et autorisations',
    description:
      'Confiez vos démarches à Zwanga. Devis après étude du dossier.',
    availability: 'open',
  },
  {
    code: 'vehicles',
    name: 'Véhicules',
    description: 'Accès à un véhicule et solutions de financement.',
    availability: 'coming_soon',
  },
  {
    code: 'equipment',
    name: 'Équipements professionnels',
    description: 'Équipements pour conducteurs et livreurs.',
    availability: 'coming_soon',
  },
  {
    code: 'fleet',
    name: 'Gestion de flotte',
    description: 'Accompagnement des propriétaires et gestionnaires de flotte.',
    availability: 'coming_soon',
  },
];
