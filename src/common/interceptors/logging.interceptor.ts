import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
  HttpException,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import type { Socket } from 'socket.io';
import { isHttpRequestAborted } from '../http-request-abort';
import { safeRequestPath, safeRequestError } from '../safe-request-log';

const GPS_EVENTS = new Set([
  'driver_location_update',
  'passenger_location_update',
]);

const IMPORTANT_WS_EVENTS = new Set([
  'join_trip',
  'leave_trip',
  'resume_boarding_detection',
  'passenger_pickup_signal',
  'send_message',
  'join_booking',
]);

const DEFAULT_GPS_SAMPLE_RATE = 0.01;

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger(LoggingInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType<'http' | 'ws'>() === 'ws') {
      return this.interceptWebSocket(context, next);
    }

    const request = context.switchToHttp().getRequest();
    const { method, ip, headers } = request;
    const url = safeRequestPath(request);
    const userAgent = headers['user-agent'] || '';
    const user = request.user;

    const now = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          const response = context.switchToHttp().getResponse();
          const { statusCode } = response;
          const responseTime = Date.now() - now;

          const logData = {
            method,
            url,
            statusCode,
            responseTime: `${responseTime}ms`,
            ip,
            userAgent,
            userId: user?.userId || 'anonymous',
          };

          // Nest appends the textual context. Winston expects metadata in the
          // first argument, not in warn's context or error's trace argument.
          if (statusCode >= 400) {
            this.logger.warn({ message: `HTTP ${method} ${url}`, ...logData });
          } else {
            this.logger.log({ message: `HTTP ${method} ${url}`, ...logData });
          }
        },
        error: (error: unknown) => {
          // The global filter already coalesces these warnings and never writes
          // to a closed socket. Do not invent a 500 or log the same abort twice.
          if (isHttpRequestAborted(error)) return;
          const candidate =
            error instanceof HttpException
              ? error.getStatus()
              : ((error as { status?: unknown; statusCode?: unknown } | null)
                  ?.status ??
                (error as { statusCode?: unknown } | null)?.statusCode);
          const statusCode =
            typeof candidate === 'number' &&
            Number.isInteger(candidate) &&
            candidate >= 400 &&
            candidate <= 599
              ? candidate
              : 500;
          const responseTime = Date.now() - now;
          const logData = {
            method,
            url,
            statusCode,
            responseTime: `${responseTime}ms`,
            ip,
            userAgent,
            userId: user?.userId || 'anonymous',
            error:
              error instanceof Error
                ? safeRequestError(error.message, request)
                : 'Unknown error',
            stack:
              statusCode >= 500 && error instanceof Error
                ? safeRequestError(error.stack, request)
                : undefined,
          };

          if (statusCode >= 500)
            this.logger.error({ message: `HTTP ${method} ${url}`, ...logData });
          else
            this.logger.warn({ message: `HTTP ${method} ${url}`, ...logData });
        },
      }),
    );
  }

  private interceptWebSocket(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<any> {
    const wsContext = context.switchToWs();
    const client = wsContext.getClient<Socket>();
    const data = wsContext.getData<Record<string, unknown> | undefined>();
    const event = wsContext.getPattern() as string | undefined;
    const now = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          if (!this.shouldLogSocketEvent(event)) {
            return;
          }

          this.logger.log({
            message: 'Socket.IO event handled',
            event,
            namespace: client.nsp?.name,
            socketId: client.id,
            userId: client.data?.userId,
            tripId: this.extractTripId(data, client),
            bookingId:
              typeof data?.bookingId === 'string' ? data.bookingId : undefined,
            responseTime: `${Date.now() - now}ms`,
            sampled: event ? GPS_EVENTS.has(event) : false,
          });
        },
        error: (error) => {
          this.logger.error({
            message: 'Socket.IO event failed',
            event,
            namespace: client.nsp?.name,
            socketId: client.id,
            userId: client.data?.userId,
            tripId: this.extractTripId(data, client),
            bookingId:
              typeof data?.bookingId === 'string' ? data.bookingId : undefined,
            responseTime: `${Date.now() - now}ms`,
            error: error.message,
            stack: error.stack,
          });
        },
      }),
    );
  }

  private shouldLogSocketEvent(event?: string): boolean {
    if (!event) {
      return false;
    }

    if (GPS_EVENTS.has(event)) {
      return Math.random() < this.getGpsSampleRate();
    }

    return IMPORTANT_WS_EVENTS.has(event);
  }

  private getGpsSampleRate(): number {
    const configuredRate = Number(process.env.GPS_LOG_SAMPLE_RATE ?? '');
    if (!Number.isFinite(configuredRate)) {
      return DEFAULT_GPS_SAMPLE_RATE;
    }

    return Math.min(Math.max(configuredRate, 0), 1);
  }

  private extractTripId(
    data: Record<string, unknown> | undefined,
    client: Socket,
  ): string | undefined {
    if (typeof data?.tripId === 'string') {
      return data.tripId;
    }

    if (typeof client.data?.tripId === 'string') {
      return client.data.tripId;
    }

    return undefined;
  }
}
