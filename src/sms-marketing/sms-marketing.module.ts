import {
  RetentionController,
  RetentionPreferencesController,
} from './retention.controller';
import { Module } from '@nestjs/common';
import { SmsMarketingServicesModule } from './sms-marketing-services.module';
import {
  SmsMarketingController,
  SmsUnsubscribeController,
} from './sms.controller';
import { SmsTracePrivacy } from './sms.trace-privacy';
import { SmsDeliveryScheduler } from './sms-delivery.scheduler';

@Module({
  imports: [SmsMarketingServicesModule],
  controllers: [
    SmsMarketingController,
    SmsUnsubscribeController,
    RetentionController,
    RetentionPreferencesController,
  ],
  providers: [SmsTracePrivacy, SmsDeliveryScheduler],
})
export class SmsMarketingModule {}
