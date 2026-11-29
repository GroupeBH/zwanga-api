import { Module } from '@nestjs/common';
import { SmsMarketingServicesModule } from './sms-marketing-services.module';
import {
  SmsMarketingController,
  SmsUnsubscribeController,
} from './sms.controller';
import { SmsTracePrivacy } from './sms.trace-privacy';

@Module({
  imports: [SmsMarketingServicesModule],
  controllers: [SmsMarketingController, SmsUnsubscribeController],
  providers: [SmsTracePrivacy],
})
export class SmsMarketingModule {}
