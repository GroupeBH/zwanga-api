import {
  FieldCohorts,
  AdminCohortsController,
  MemberCohortsController,
} from './field-cohorts';
import { InternalTeamsController } from './internal-teams.controller';
import {
  TeamDirectoryController,
  TeamEditorController,
} from './team-directory.controller';
import { Module } from '@nestjs/common';
import { FinanceOtpModule } from '../otp/finance-otp.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/entities/user.entity';
import { Trip } from '../trips/entities/trip.entity';
import { SupportModule } from '../support/support.module';
import { ReferralsModule } from '../referrals/referrals.module';
import { PartnersController } from './partners.controller';
import { PartnersService } from './partners.service';
import { FleetRegistryController } from './fleet-registry.controller';
import { FleetRegistryService } from './fleet-registry.service';
import { FleetApplicationsService } from './fleet-applications.service';
import { FleetApplicationsController } from './fleet-applications.controller';
import { FleetPaymentsService } from './fleet-payments.service';
import { FleetPaymentsController } from './fleet-payments.controller';
import { FieldReferralsService } from './field-referrals.service';
import { FieldReferralsController } from './field-referrals.controller';
import { FieldSmsController } from './field-sms.controller';
import { FieldSmsService } from './field-sms.service';
import { SmsMarketingServicesModule } from '../sms-marketing/sms-marketing-services.module';
import { AdminFieldAgentCardController, FieldAgentCardController, PublicFieldAgentController } from './field-agent-card.controller';
import { AdminFieldRequestsInboxController, AdminFieldRequestsController, FieldRequestsController } from './field-requests.controller';
import { FieldRequestsService } from './field-requests.service';
import { AdminFieldReportsController, FieldReportsController } from './field-reports.controller';
import { FieldReportsService } from './field-reports.service';
import { FieldAgentCardService } from './field-agent-card.service';
import { FieldPerformanceService } from './field-performance.service';
import { FieldPerformanceController, AdminFieldPerformanceController } from './field-performance.controller';
import { PartnerFieldLead, PartnerFieldTarget, PartnerFieldTicket, PartnerMember, PartnerOrganization } from './partner.entities';

@Module({
  imports: [TypeOrmModule.forFeature([PartnerOrganization, PartnerMember, PartnerFieldLead, PartnerFieldTarget, PartnerFieldTicket, User, Trip]), SupportModule, ReferralsModule, SmsMarketingServicesModule, FinanceOtpModule],
  controllers: [
    InternalTeamsController,
    TeamDirectoryController,
    TeamEditorController,
    AdminCohortsController,
    MemberCohortsController,
    PartnersController,
    FleetRegistryController,
    FleetPaymentsController,
    FleetApplicationsController,
    FieldReferralsController,
    FieldSmsController,
    FieldAgentCardController,
    PublicFieldAgentController,
    AdminFieldAgentCardController,
    FieldRequestsController,
    AdminFieldRequestsController,
    AdminFieldRequestsInboxController,
    FieldPerformanceController,
    AdminFieldPerformanceController,
    FieldReportsController,
    AdminFieldReportsController,
  ],
  providers: [
    FieldCohorts,
    PartnersService,
    FleetRegistryService,
    FleetPaymentsService,
    FleetApplicationsService,
    FieldReferralsService,
    FieldSmsService,
    FieldAgentCardService,
    FieldRequestsService,
    FieldPerformanceService,
    FieldReportsService,
  ],
})
export class PartnersModule {}
