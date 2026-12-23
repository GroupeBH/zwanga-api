import {
  ExecutionContext,
  HttpException,
  Logger,
  LoggerService,
} from '@nestjs/common';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { stripVTControlCharacters } from 'node:util';
import { WinstonLogger } from 'nest-winston';
import {
  createLogger,
  transports,
  type Logger as TransportLogger,
} from 'winston';
import { lastValueFrom, of, throwError } from 'rxjs';
import { LoggingInterceptor } from '../interceptors/logging.interceptor';
import { PaymentReconciliationService } from '../../payments/payment-reconciliation.service';
import {
  applicationConsoleFormat,
  applicationLogFormat,
} from './logger.formats';

describe('N46: Nest -> Winston -> actual console/file formats (memory only)', () => {
  let transportLogger: TransportLogger, previous: LoggerService;
  let consoleOutput: string[], jsonOutput: string[];
  let consoleSink: PassThrough, jsonSink: PassThrough;
  beforeEach(() => {
    previous = (Logger as unknown as { staticInstanceRef: LoggerService })
      .staticInstanceRef;
    consoleOutput = [];
    jsonOutput = [];
    consoleSink = new PassThrough();
    jsonSink = new PassThrough();
    consoleSink.on('data', (chunk: Buffer) =>
      consoleOutput.push(chunk.toString()),
    );
    jsonSink.on('data', (chunk: Buffer) => jsonOutput.push(chunk.toString()));
    transportLogger = createLogger({
      level: 'debug',
      format: applicationLogFormat(),
      defaultMeta: { service: 'zwanga-backend' },
      transports: [
        new transports.Stream({
          stream: consoleSink,
          format: applicationConsoleFormat(),
        }),
        new transports.Stream({ stream: jsonSink }),
      ],
    });
    Logger.overrideLogger(new WinstonLogger(transportLogger));
  });
  afterEach(async () => {
    Logger.overrideLogger(previous);
    const finished = once(transportLogger, 'finish');
    transportLogger.end();
    await finished;
    transportLogger.close();
    consoleSink.destroy();
    jsonSink.destroy();
    jest.restoreAllMocks();
  });
  const output = () => {
    const line = stripVTControlCharacters(consoleOutput.join('')).trim();
    const event = JSON.parse(jsonOutput.join('').trim()) as Record<
      string,
      unknown
    >;
    return {
      line,
      event,
      consoleFields: JSON.parse(line.slice(line.indexOf(' {') + 1)) as Record<
        string,
        unknown
      >,
    };
  };
  function http(request: Record<string, unknown>, statusCode = 200) {
    return {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          headers: {},
          ip: '127.0.0.1',
          user: { userId: 'synthetic-account' },
          ...request,
        }),
        getResponse: () => ({ statusCode }),
      }),
    } as unknown as ExecutionContext;
  }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  it.each([
    ['PawaPayService', 'PAWAPAY_CALLBACK_UNAUTHORIZED'],
    ['PaymentReview', 'PAYMENT_REVIEW_REQUIRED paymentId=00000000-0000-4000-8000-000000000111, reason=FLEXPAY_LATE_SUCCESS'],
    ['PaymentReview', 'PAYMENT_REVIEW_REQUIRED paymentId=00000000-0000-4000-8000-000000000111, reason=BOOKING_PAYMENT_CONFLICT'],
    ['FieldSmsService', 'FIELD_SMS_REVIEW campaign=00000000-0000-4000-8000-000000000111 signals=credentials,amount'],
  ])('reserves the operational signal for %s', async (context, message) => {
    Logger.warn(message, 'LoggingInterceptor');
    Logger.warn(message + ' extra', context);
    Logger.warn(message, context);
    await flush();
    expect(consoleOutput.join('').split(message.split(' ')[0])).toHaveLength(2);
  });

  it('does not emit the review alarm marker from a URL, user agent or exception', async () => {
    const marker = 'PAYMENT_REVIEW_REQUIRED';
    const request = http({
      url: '/api/v1/test/' + marker,
      headers: { 'user-agent': marker },
    });
    const error = new Error(marker);
    await expect(
      lastValueFrom(
        new LoggingInterceptor().intercept(request, {
          handle: () => throwError(() => error),
        }),
      ),
    ).rejects.toBe(error);
    await flush();
    expect(consoleOutput.join('')).toContain('LoggingInterceptor');
    expect(consoleOutput.join('')).not.toContain(marker);
  });

  it.each([true, false])(
    'emits the review signal only on a confirmed transition, acknowledged=%s',
    async (acknowledged) => {
      const job = {
        paymentId: '00000000-0000-4000-8000-000000000111',
        attempts: 12,
        revision: 1,
        provider: 'flexpay',
        orderNumber: 'synthetic',
        createdAt: new Date(),
      };
      const query = jest
        .fn()
        .mockResolvedValueOnce([[job], 1])
        .mockResolvedValueOnce(
          acknowledged ? [[{ reviewRequiredAt: new Date() }], 1] : [[], 0],
        );
      const worker = new PaymentReconciliationService(
        { query } as never,
        { reconcilePayment: jest.fn().mockResolvedValue(false) } as never,
      );
      await worker.reconcile();
      await flush();
      expect(
        consoleOutput.join('').match(/PAYMENT_REVIEW_REQUIRED/g) ?? [],
      ).toHaveLength(acknowledged ? 1 : 0);
    },
  );

  it.each([
    [201, false, 'info'],
    [409, false, 'warn'],
    [401, true, 'warn'],
    [503, true, 'error'],
    [500, true, 'error'],
  ] as const)(
    'preserves fields, textual context and log level for HTTP %s, thrown=%s',
    async (status, thrown, level) => {
      const original = thrown
        ? new HttpException('Synthetic failure', status)
        : { accepted: true };
      const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
      const result = new LoggingInterceptor().intercept(
        http({ url: '/api/v1/bookings' }, status),
        {
          handle: () => (thrown ? throwError(() => original) : of(original)),
        },
      );
      clock.mockReturnValue(125);
      if (thrown) await expect(lastValueFrom(result)).rejects.toBe(original);
      else expect(await lastValueFrom(result)).toBe(original);
      await flush();
      const { line, event, consoleFields } = output();
      expect(event).toMatchObject({
        level,
        context: 'LoggingInterceptor',
        message: 'HTTP POST /api/v1/bookings',
        method: 'POST',
        url: '/api/v1/bookings',
        statusCode: status,
        responseTime: '25ms',
        userId: 'synthetic-account',
      });
      expect(consoleFields).toMatchObject({
        statusCode: status,
        responseTime: '25ms',
      });
      expect(line).toContain('[LoggingInterceptor] HTTP POST /api/v1/bookings');
      expect(line).not.toContain('[object Object]');
      expect(line.split('\n')).toHaveLength(1);
      if (thrown && status >= 500) expect(typeof event.stack).toBe('string');
      else expect(event.stack).toBeUndefined();
    },
  );

  it.each([
    '/api/v1/tracking/public/synthetic%2Dsecret',
    '/api/v1/sms/s/synthetic-secret',
  ])(
    'keeps bearer paths and query values out of messages, metadata and stacks (%s)',
    async (path) => {
      const url = `${path}?accessToken=synthetic-query`;
      const error = new Error(`Failed GET ${url}`);
      error.stack = `Error: Failed GET ${url}\n at route(${decodeURIComponent(url)})`;
      await expect(
        lastValueFrom(
          new LoggingInterceptor().intercept(
            http({
              originalUrl: url,
              url,
              body: { password: 'synthetic-body-secret' },
              headers: {
                authorization: 'Bearer synthetic-header-secret',
                cookie: 'synthetic-cookie',
                'user-agent': 'Synthetic\nFORGED',
              },
            }),
            { handle: () => throwError(() => error) },
          ),
        ),
      ).rejects.toBe(error);
      await flush();
      const { line, event } = output();
      const everything = consoleOutput.join('') + jsonOutput.join('');
      for (const sensitive of [
        'synthetic-secret',
        'synthetic%2Dsecret',
        'synthetic-query',
        'synthetic-body-secret',
        'synthetic-header-secret',
        'synthetic-cookie',
      ])
        expect(everything).not.toContain(sensitive);
      expect(event.url).toContain('[redacted]');
      expect(event).not.toHaveProperty('body');
      expect(event).not.toHaveProperty('headers');
      expect(line.split('\n')).toHaveLength(1);
      expect(event.error).toContain('[redacted]');
      expect(event.stack).toContain('[redacted]');
    },
  );

  it('does not change production warn-level filtering or log response payloads', async () => {
    transportLogger.level = 'warn';
    const payload = { token: 'synthetic-response-secret' };
    expect(
      await lastValueFrom(
        new LoggingInterceptor().intercept(http({ url: '/health/live' }), {
          handle: () => of(payload),
        }),
      ),
    ).toBe(payload);
    await flush();
    expect(consoleOutput).toEqual([]);
    expect(jsonOutput).toEqual([]);
  });

  it('still leaves aborted requests to the coalescing exception filter', async () => {
    const error = Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    await expect(
      lastValueFrom(
        new LoggingInterceptor().intercept(http({ url: '/api/v1/uploads' }), {
          handle: () => throwError(() => error),
        }),
      ),
    ).rejects.toBe(error);
    await flush();
    expect(consoleOutput).toEqual([]);
    expect(jsonOutput).toEqual([]);
  });

  const ws = (event: string) =>
    ({
      getType: () => 'ws',
      switchToWs: () => ({
        getClient: () => ({
          id: 'synthetic-socket',
          nsp: { name: '/tracking' },
          data: { userId: 'synthetic-account' },
        }),
        getData: () => ({
          tripId: 'synthetic-trip',
          content: 'synthetic-chat-content',
        }),
        getPattern: () => event,
      }),
    }) as unknown as ExecutionContext;
  it.each([false, true])(
    'preserves WebSocket event fields without logging the message body, failed=%s',
    async (failed) => {
      const error = new Error('Synthetic socket failure');
      const result = new LoggingInterceptor().intercept(ws('send_message'), {
        handle: () => (failed ? throwError(() => error) : of('ok')),
      });
      if (failed) await expect(lastValueFrom(result)).rejects.toBe(error);
      else expect(await lastValueFrom(result)).toBe('ok');
      await flush();
      const { line, event } = output();
      expect(event).toMatchObject({
        context: 'LoggingInterceptor',
        event: 'send_message',
        tripId: 'synthetic-trip',
        namespace: '/tracking',
        socketId: 'synthetic-socket',
        level: failed ? 'error' : 'info',
      });
      expect(line).not.toContain('[object Object]');
      expect(consoleOutput.join('') + jsonOutput.join('')).not.toContain(
        'synthetic-chat-content',
      );
    },
  );
  it('keeps successful GPS events sampled rather than logging every location', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(1);
    await lastValueFrom(
      new LoggingInterceptor().intercept(ws('driver_location_update'), {
        handle: () => of('ok'),
      }),
    );
    await flush();
    expect(consoleOutput).toEqual([]);
    expect(jsonOutput).toEqual([]);
  });
});
