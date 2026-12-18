import { Module, Global } from '@nestjs/common';
import { WinstonModule } from 'nest-winston';
import * as winston from 'winston';
import { ConfigService } from '@nestjs/config';
import { join } from 'path';
import {
  applicationConsoleFormat,
  applicationLogFormat,
} from './logger.formats';

@Global()
@Module({
  imports: [
    WinstonModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const nodeEnv = configService.get<string>('NODE_ENV') || 'development';
        const logDir = configService.get<string>('LOG_DIR') || './logs';
        const logLevel =
          configService.get<string>('LOG_LEVEL') ||
          (nodeEnv === 'production' ? 'warn' : 'debug');

        return {
          level: logLevel,
          format: applicationLogFormat(),
          defaultMeta: { service: 'zwanga-backend' },
          transports: [
            // Console transport
            new winston.transports.Console({
              level: logLevel,
              format: applicationConsoleFormat(),
            }),
            // File transport for errors
            new winston.transports.File({
              filename: join(logDir, 'error.log'),
              level: 'error',
              maxsize: 5242880, // 5MB
              maxFiles: 5,
            }),
            // File transport for all logs
            new winston.transports.File({
              filename: join(logDir, 'combined.log'),
              level: logLevel,
              maxsize: 5242880, // 5MB
              maxFiles: 5,
            }),
          ],
          exceptionHandlers: [
            new winston.transports.File({
              filename: join(logDir, 'exceptions.log'),
            }),
          ],
          rejectionHandlers: [
            new winston.transports.File({
              filename: join(logDir, 'rejections.log'),
            }),
          ],
        };
      },
    }),
  ],
  exports: [WinstonModule],
})
export class LoggerModule {}
