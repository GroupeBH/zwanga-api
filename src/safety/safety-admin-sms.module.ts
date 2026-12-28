import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { MobishastraSmsService } from '../otp/mobishastra-sms.service';
import { SafetyAdminSmsService } from './safety-admin-sms.service';

@Module({
  imports: [HttpModule],
  providers: [MobishastraSmsService, SafetyAdminSmsService],
  exports: [SafetyAdminSmsService],
})
export class SafetyAdminSmsModule {}
