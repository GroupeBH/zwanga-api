import { Module } from '@nestjs/common';
import { MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { MarketingAnalytics } from './marketing.analytics';

@Module({
  controllers: [MarketingController],
  providers: [MarketingService, MarketingAnalytics],
})
export class MarketingModule {}
