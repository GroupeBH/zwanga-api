import { BadRequestException } from '@nestjs/common';
import type { ProServiceCase } from './pro-service.entities';
import { DOCUMENT_OPTIONS, ServiceApplication, ServiceCode } from './pro-service.types';
import { DOCUMENT_PACK_CODES } from './document-pack.types';

export function canEditDocumentCase(item: Pick<ProServiceCase, 'serviceCode' | 'status' | 'acceptedAt'> & Partial<Pick<ProServiceCase, 'quote'>>, signingAvailable = false) {
  return item.serviceCode === 'documents' && (signingAvailable || !item.quote?.intake);
}

export function documentCaseEditMode(item: Pick<ProServiceCase, 'status' | 'acceptedAt' | 'acceptedQuoteVersion'>): 'full' | 'add_documents' | 'renewal' {
  if (item.status === 'completed') return 'renewal';
  return item.acceptedAt || item.acceptedQuoteVersion != null || ['accepted', 'processing', 'ready', 'completed'].includes(item.status)
    ? 'add_documents' : 'full';
}

export function normalizeServiceApplication(serviceCode: ServiceCode, app: ServiceApplication, consent: boolean): ServiceApplication {
  if (consent !== true) throw new BadRequestException('Votre accord pour être contacté est nécessaire.');
  const application = {
    ...(app.documentVehicleType ? { documentVehicleType: app.documentVehicleType } : {}),
    ...(app.documentPack ? { documentPack: { code: app.documentPack.code, version: app.documentPack.version } } : {}),
    fullName: app.fullName.trim(), phone: app.phone.trim(),
    vehicleDescription: app.vehicleDescription.trim(), plate: app.plate?.trim().toUpperCase() || '',
    documents: [...app.documents].sort(), description: app.description.trim(),
  };
  if (app.documentPack && serviceCode !== 'documents') throw new BadRequestException('Ce pack est réservé aux documents.');
  if (app.documentVehicleType != null && (serviceCode !== 'documents' || !DOCUMENT_PACK_CODES.includes(app.documentVehicleType)))
    throw new BadRequestException('Type de véhicule invalide pour cette demande.');
  if (app.documentPack && app.documentVehicleType && app.documentPack.code !== app.documentVehicleType)
    throw new BadRequestException('Le type de véhicule ne correspond pas au pack.');
  if (application.fullName.length < 3 || application.phone.replace(/\D/g, '').length < 8)
    throw new BadRequestException('Renseignez votre nom et un numéro de contact valide.');
  if (serviceCode === 'documents' && (!application.documents.length || application.documents.some(code => !DOCUMENT_OPTIONS.some(([known]) => known === code))))
    throw new BadRequestException('Choisissez au moins un document proposé.');
  if (serviceCode !== 'documents' && application.description.length < 10)
    throw new BadRequestException('Précisez votre besoin.');
  return application;
}

export function sameApplication(left: ServiceApplication, right: ServiceApplication) {
  return ['fullName', 'phone', 'vehicleDescription', 'plate', 'documents', 'description', 'documentPack', 'documentVehicleType']
    .every(key => JSON.stringify(left[key]) === JSON.stringify(right[key]));
}
