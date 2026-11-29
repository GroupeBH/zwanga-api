import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';

export function bullJobsEnabled(config: Pick<ConfigService, 'get'>): boolean {
  const value = config.get('BULLMQ_ENABLED');
  if (value !== undefined && value !== 'true' && value !== 'false')
    throw new Error('BULLMQ_ENABLED_INVALID');
  return value === 'true';
}

export interface JobsSettings {
  prefix: string;
  connection: RedisOptions;
}

/** No cache fallback: separate DB numbers do not isolate Redis eviction/memory. */
export function jobsSettings(config: Pick<ConfigService, 'get'>): JobsSettings {
  const fail = (): never => {
    throw new Error('BULLMQ_CONFIGURATION_INVALID');
  };
  const raw = config.get<string>('BULLMQ_REDIS_URL');
  let url: URL;
  try {
    url = new URL(raw ?? '');
  } catch {
    return fail();
  }
  if (
    !['redis:', 'rediss:'].includes(url.protocol) ||
    url.search ||
    url.hash ||
    !url.hostname ||
    !/^\/(?:0|[1-9]\d?)?$/.test(url.pathname || '/')
  )
    return fail();
  const production = config.get('NODE_ENV') === 'production';
  if (production && (url.protocol !== 'rediss:' || !url.password))
    return fail();
  const host = url.hostname.toLowerCase();
  const port = Number(url.port || 6379);
  const cacheUrl = config.get<string>('REDIS_URL');
  let cacheHost = String(config.get('REDIS_HOST') ?? 'localhost').toLowerCase();
  let cachePort = Number(config.get('REDIS_PORT') ?? 6379);
  if (cacheUrl) {
    try {
      const c = new URL(cacheUrl);
      cacheHost = c.hostname.toLowerCase();
      cachePort = Number(c.port || 6379);
    } catch {
      return fail();
    }
  }
  const canonicalHost = (h: string) =>
    ['127.0.0.1', 'localhost', '[::1]'].includes(h)
      ? 'loopback'
      : h.replace(/\.$/, '');
  if (canonicalHost(host) === canonicalHost(cacheHost) && port === cachePort)
    return fail();
  const prefix = config.get<string>('BULLMQ_PREFIX') || 'zwanga-jobs';
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(prefix)) return fail();
  try {
    return {
      prefix,
      connection: {
        host,
        port,
        db: Number(url.pathname.slice(1) || 0),
        username: url.username ? decodeURIComponent(url.username) : undefined,
        password: url.password ? decodeURIComponent(url.password) : undefined,
        ...(url.protocol === 'rediss:'
          ? { tls: { rejectUnauthorized: true } }
          : {}),
        connectTimeout: 5000,
        retryStrategy: (attempt: number) => Math.min(250 * attempt, 5000),
      },
    };
  } catch {
    return fail();
  }
}

/** API validates the cutover, but opens no queue connections and consumes no jobs. */
@Injectable()
export class BackgroundJobsConfig implements OnModuleInit {
  constructor(private readonly config: ConfigService) {}
  onModuleInit() {
    if (bullJobsEnabled(this.config)) jobsSettings(this.config);
  }
}
