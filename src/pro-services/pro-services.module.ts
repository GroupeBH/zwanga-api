import { DocumentCallbackController } from './document-callback.controller';
import { KycEvidenceServicesModule } from '../users/kyc-evidence/kyc-evidence-services.module';
import { DocumentIntakeController } from './document-intake.controller';
import { DocumentIntakeService } from './document-intake.service';
import { Module } from '@nestjs/common';
import { ProServicesController } from './pro-services.controller';
import { ProServiceStore } from './pro-service.store';
import { ProServiceWorkflow } from './pro-service.workflow';
import { ProServiceFinance } from './pro-service.finance';
import { ProServiceConfiguration } from './pro-service.configuration';

import {
  DocumentModelsController,
  MyDocumentsController,
} from './personal-documents.controller';
import { PersonalDocumentsService } from './personal-documents.service';

@Module({
  imports: [KycEvidenceServicesModule],
  controllers: [
    // Register /mine/documents before the legacy /mine/:id UUID matcher.
    MyDocumentsController,
    DocumentCallbackController,
    ProServicesController,
    DocumentIntakeController,
    DocumentModelsController,
  ],
  providers: [
    PersonalDocumentsService,
    DocumentIntakeService,
    ProServiceStore,
    ProServiceWorkflow,
    ProServiceFinance,
    ProServiceConfiguration,
  ],
})
export class ProServicesModule {}
