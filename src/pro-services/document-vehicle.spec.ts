import { ValidationPipe } from '@nestjs/common';
import {
  normalizeServiceApplication,
  sameApplication,
} from './document-case.policy';
import { ApplicationDto } from './pro-service.dto';
import type { ServiceApplication } from './pro-service.types';

const application: ServiceApplication = {
  fullName: 'Compte de test',
  phone: '0000000000',
  vehicleDescription: '',
  plate: '',
  documents: ['nouveau-permis'],
  description: '',
};

describe('document vehicle persistence and compatibility', () => {
  it('retains the chosen vehicle but strips client-provided indicative prices', () => {
    const result = normalizeServiceApplication(
      'documents',
      {
        ...application,
        documentVehicleType: 'taxi',
        documentPackEstimate: { totalMinor: 1 },
      } as any,
      true,
    );
    expect(result.documentVehicleType).toBe('taxi');
    expect(result).not.toHaveProperty('documentPackEstimate');
  });
  it('keeps old payloads unchanged and distinguishes vehicle changes for idempotency and engaged dossier locking', () => {
    const old = normalizeServiceApplication('documents', application, true);
    expect(old).not.toHaveProperty('documentVehicleType');
    expect(sameApplication(old, application)).toBe(true);
    expect(sameApplication(old, { ...old, documentVehicleType: 'moto' })).toBe(
      false,
    );
    expect(
      sameApplication(
        { ...old, documentVehicleType: 'moto' },
        { ...old, documentVehicleType: 'taxi' },
      ),
    ).toBe(false);
    expect(
      sameApplication(
        { ...old, documentVehicleType: 'taxi' },
        { ...old, documentVehicleType: 'taxi' },
      ),
    ).toBe(true);
  });
  it('rejects unknown types, other service types and incompatible legacy packs', () => {
    expect(() =>
      normalizeServiceApplication(
        'documents',
        { ...application, documentVehicleType: 'truck' } as any,
        true,
      ),
    ).toThrow('Type de véhicule');
    expect(() =>
      normalizeServiceApplication(
        'equipment',
        { ...application, documentVehicleType: 'taxi' },
        true,
      ),
    ).toThrow('Type de véhicule');
    expect(() =>
      normalizeServiceApplication(
        'documents',
        {
          ...application,
          documentVehicleType: 'taxi',
          documentPack: { code: 'moto', version: 1 },
        },
        true,
      ),
    ).toThrow('ne correspond pas');
  });
  it('accepts only known vehicle enums through the application DTO while retaining old clients', async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const metadata = { type: 'body' as const, metatype: ApplicationDto };
    for (const documentVehicleType of [
      'moto',
      'private-car',
      'taxi',
      'minibus',
    ]) {
      await expect(
        pipe.transform({ ...application, documentVehicleType }, metadata),
      ).resolves.toMatchObject({ documentVehicleType });
    }
    await expect(pipe.transform(application, metadata)).resolves.toBeDefined();
    await expect(
      pipe.transform(
        { ...application, documentVehicleType: 'truck' },
        metadata,
      ),
    ).rejects.toThrow();
  });
});
