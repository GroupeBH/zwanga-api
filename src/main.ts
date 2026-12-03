import { NestFactory } from '@nestjs/core';
import {
  ValidationPipe,
  BadRequestException,
  Logger,
  ShutdownSignal,
} from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import type { ApiRuntimeConfiguration } from './config/runtime.config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfiguredIoAdapter } from './common/configured-io.adapter';
import { HealthController } from './health/health.controller';
import { createCorsOptions } from './common/cors-policy';
import { configureHttpSecurity } from './common/http-security';
import { trustedProxyCidrs } from './common/trusted-proxy';
import { WINSTON_MODULE_NEST_PROVIDER } from 'nest-winston';
import { join } from 'path';
import { AppModule } from './app.module';
import { createResilientRedisAdapter } from './common/resilient-redis.adapter';
import { createClient } from 'redis';
import {
  buildRedisClientOptions,
  connectRedisWithDeadline,
  redisOptionsUseTls,
} from './common/utils/redis-options';
import type { Server, ServerOptions } from 'socket.io';
import type { Server as HttpServer } from 'http';
import type { Socket } from 'net';
import { ApiExceptionFilter } from './common/filters/api-exception.filter';
import { isLocalUploadKey, verifyLocalUpload } from './common/local-upload-policy';
import type { Request, Response } from 'express';
import { resolve } from 'path';

class RedisSocketIoAdapter extends ConfiguredIoAdapter {
  private redisAdapter?: ReturnType<typeof createResilientRedisAdapter>;
  private readonly socketIoServers = new Set<Server>();
  private pubClient?: ReturnType<typeof createClient>;
  private subClient?: ReturnType<typeof createClient>;

  constructor(app: NestExpressApplication, configService: ConfigService) {
    super(app, configService);
  }

  setRedisAdapter(redisAdapter: ReturnType<typeof createResilientRedisAdapter>): void {
    this.redisAdapter = redisAdapter;
    for (const server of this.socketIoServers) {
      if ('adapter' in server && typeof server.adapter === 'function') {
        server.adapter(redisAdapter);
      }
    }
  }

  setRedisClients(
    pubClient: ReturnType<typeof createClient>,
    subClient: ReturnType<typeof createClient>,
  ): void {
    this.pubClient = pubClient;
    this.subClient = subClient;
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const io = super.createIOServer(port, options) as Server;
    this.socketIoServers.add(io);
    if (this.redisAdapter) {
      io.adapter(this.redisAdapter);
    }
    return io;
  }

  async dispose(): Promise<void> {
    await super.dispose();
    await Promise.allSettled([
      this.subClient?.isOpen ? this.subClient.disconnect() : Promise.resolve(),
      this.pubClient?.isOpen ? this.pubClient.disconnect() : Promise.resolve(),
    ]);
  }
}

async function configureSocketIoRedisAdapter(
  redisIoAdapter: RedisSocketIoAdapter,
  configService: ConfigService,
): Promise<void> {
  const logger = new Logger('Socket.IO');
  const redisOptions = buildRedisClientOptions(configService);
  const pubClient = createClient(redisOptions);
  const subClient = pubClient.duplicate();

  pubClient.on('error', (error) => {
    logger.error(`Redis pub client error: ${error.message}`);
  });
  subClient.on('error', (error) => {
    logger.error(`Redis sub client error: ${error.message}`);
  });

  try {
    await Promise.all([connectRedisWithDeadline(pubClient), connectRedisWithDeadline(subClient)]);
  } catch (error) {
    await Promise.allSettled([
      subClient.isOpen ? subClient.disconnect() : Promise.resolve(),
      pubClient.isOpen ? pubClient.disconnect() : Promise.resolve(),
    ]);
    logger.error('Redis is unavailable; refusing to start Socket.IO.');
    throw error;
  }

  redisIoAdapter.setRedisClients(pubClient, subClient);
  // Aggregate outages instead of logging every failed GPS publication.
  let adapterFailures = 0, lastAdapterWarning = 0;
  redisIoAdapter.setRedisAdapter(createResilientRedisAdapter(pubClient, subClient, (client, operation) => {
    adapterFailures++;
    if (Date.now() - lastAdapterWarning >= 5000) {
      lastAdapterWarning = Date.now();
      logger.warn(`socketio_redis_operation_failed client=${client} operation=${operation} total=${adapterFailures}`);
    }
  }));
  logger.log(
    `Redis adapter connected${redisOptionsUseTls(redisOptions) ? ' with TLS' : ''}`,
  );
}

function configureHttpGracefulShutdown(app: NestExpressApplication): void {
  const logger = new Logger('GracefulShutdown');
  let shuttingDown = false;
  const server = app.getHttpServer() as HttpServer & {
    closeIdleConnections?: () => void;
    closeAllConnections?: () => void;
  };
  const sockets = new Set<Socket>();

  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  process.once('SIGTERM', () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.warn(
      'SIGTERM received; draining HTTP requests before application shutdown',
    );
    server.closeIdleConnections?.();

    const forceCloseTimer = setTimeout(() => {
      logger.warn(
        `Force closing ${sockets.size} remaining HTTP connection(s) after 30s`,
      );
      server.closeAllConnections?.();
      for (const socket of sockets) {
        socket.destroy();
      }
    }, 30_000);
    forceCloseTimer.unref();
  });
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    forceCloseConnections: false,
    rawBody: true,
  });

  app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));
  app.useGlobalFilters(new ApiExceptionFilter());
  configureHttpGracefulShutdown(app);
  app.enableShutdownHooks([ShutdownSignal.SIGTERM, ShutdownSignal.SIGINT], {
    useProcessExit: true,
  });

  const configService = app.get(ConfigService);
  const trustedProxies = trustedProxyCidrs(configService.get<string>('TRUSTED_PROXY_CIDRS'));
  app.set('trust proxy', trustedProxies);
  if (!trustedProxies && configService.get('NODE_ENV') === 'production')
    app.get(WINSTON_MODULE_NEST_PROVIDER).warn('TRUSTED_PROXY_CIDRS absent: configure the load-balancer subnet CIDRs before enabling pre-auth IP limits.', 'Bootstrap');
  const apiPrefix = configService.get<string>('API_PREFIX') || 'api/v1';
  configureHttpSecurity(app.getHttpAdapter().getInstance(), apiPrefix);
  const redisIoAdapter = new RedisSocketIoAdapter(app, configService);
  app.useWebSocketAdapter(redisIoAdapter);
  await configureSocketIoRedisAdapter(redisIoAdapter, configService);

  // Global prefix
  app.setGlobalPrefix(apiPrefix, {
    exclude: ['health', 'health/live'],
  });

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
      exceptionFactory: (errors) => {
        const messages = errors
          .map((error) => {
            const constraints = error.constraints
              ? Object.values(error.constraints)
              : [`${error.property} has invalid value`];
            return constraints;
          })
          .flat();
        return new BadRequestException({
          error: 'Bad Request',
          message: messages,
          statusCode: 400,
        });
      },
    }),
  );

  // CORS
  app.enableCors(createCorsOptions(configService));

  // Serve static files (uploads) - only if not using S3
  const useS3 = configService.get<string>('AWS_S3_BUCKET_NAME') ? true : false;
  if (!useS3) {
    const uploadDest = configService.get<string>('UPLOAD_DEST') || './uploads';
    const root = resolve(uploadDest);
    const secret = configService.get<string>('LOCAL_UPLOAD_SIGNING_SECRET') || configService.get<string>('JWT_SECRET') || '';
    app.use('/uploads', (req: Request, res: Response) => {
      const key = req.path.replace(/^\//, '');
      if (!isLocalUploadKey(key) || (key.startsWith('kyc/') &&
          !verifyLocalUpload(key, req.query.expires, req.query.signature, secret))) {
        res.sendStatus(404); return;
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', key.startsWith('kyc/') ? 'private, no-store' : 'public, max-age=3600');
      res.sendFile(resolve(root, key), error => { if (error && !res.headersSent) res.sendStatus(404); });
    });
  }

  // Swagger configuration
  const config = new DocumentBuilder()
    .setTitle('ZWANGA API')
    .setDescription('API documentation for ZWANGA carpooling platform')
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'JWT',
        description: 'Enter JWT token',
        in: 'header',
      },
      'JWT-auth',
    )
    .addTag('Auth', 'Authentication endpoints')
    .addTag('Users', 'User management endpoints')
    .addTag('Vehicles', 'Vehicle management endpoints')
    .addTag('Trips', 'Trip management endpoints')
    .addTag('Bookings', 'Booking management endpoints')
    .addTag('Tracking', 'Trip tracking and public sharing endpoints')
    .addTag('Chat', 'Chat endpoints')
    .addTag('Ratings', 'Rating endpoints')
    .addTag('Payments', 'Payment endpoints')
    .addTag('Wallet', 'Zwanga token wallet endpoints')
    .addTag('Driver Settlements', 'Driver earnings and payout endpoints')
    .addTag('Subscriptions', 'Subscription endpoints')
    .addTag('Admin', 'Admin endpoints')
    .addTag('Support', 'Support & helpdesk endpoints')
    .addTag('FAQ', 'Foire aux questions')
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup(`${apiPrefix}/docs`, app, document);

  const port = configService.getOrThrow<ApiRuntimeConfiguration>('runtime').http.port;
  const host = configService.get<string>('HOST') || '0.0.0.0';
  // ALB liveness must not recycle every worker during a shared dependency
  // outage. Verify readiness/schema once before accepting any HTTP traffic.
  await app.init();
  await app.get(HealthController).check();
  await app.listen(port, host);

  console.log(
    `Application zwanga backend is running on host ${host} and port ${port}`,
  );
  console.log(
    `Swagger documentation: http://localhost:${port}/${apiPrefix}/docs`,
  );
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error(error?.message || 'Application failed to start', error?.stack);
  process.exit(1);
});
