import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { KycEvidenceRepository } from './kyc-evidence.repository';
import { KycEvidenceService } from './kyc-evidence.service';
import { KycEvidenceStorage } from './kyc-evidence.storage';
import { KycEvidenceTransport } from './kyc-evidence.transport';
import { DiditFullCollector } from './didit-full-collector';
import { DiditArchiveTransport } from './didit-archive.transport';

const services = [
  DiditFullCollector,
  DiditArchiveTransport,
  KycEvidenceRepository,
  KycEvidenceService,
  KycEvidenceStorage,
  KycEvidenceTransport,
];
@Module({ imports: [ConfigModule], providers: services, exports: services })
export class KycEvidenceServicesModule {}
