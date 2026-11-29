import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { BackgroundJobsConfig } from './jobs.config';

@Module({ imports: [ConfigModule], providers: [BackgroundJobsConfig] })
export class BackgroundJobsConfigModule {}
