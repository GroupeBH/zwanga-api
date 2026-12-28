import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { isAbsolute, relative } from 'node:path';
import { ConfigModule, configurationOptions } from './config.module';
import { validateRuntimeEnvironment } from './runtime.config';

describe('typed runtime configuration', () => {
  it('keeps legacy flat values and unknown provider settings unchanged', () => {
    const env = {
      PORT: '5202',
      THROTTLE_TTL: '45',
      THROTTLE_LIMIT: '12',
      DATABASE_POOL_MAX: '7',
      PROVIDER_OPTION: 'custom',
    };
    const validated = validateRuntimeEnvironment(env, 'api');
    expect(validated).toMatchObject(env);
    expect(validated.runtime).toEqual({
      role: 'api',
      http: { port: 5202, throttle: { ttl: 45000, limit: 12 } },
      database: { poolMax: 7, synchronize: false },
    });
    expect(env).not.toHaveProperty('runtime');
  });

  it('preserves defaults and millisecond TTL precedence', () => {
    expect(validateRuntimeEnvironment({}, 'api').runtime).toMatchObject({
      http: { port: 5200, throttle: { ttl: 60000, limit: 10 } },
    });
    expect(
      validateRuntimeEnvironment(
        { THROTTLE_TTL: '60', THROTTLE_TTL_MS: '1500' },
        'api',
      ).runtime,
    ).toMatchObject({ http: { throttle: { ttl: 1500 } } });
  });

  it.each([
    ['SAFETY_ADMIN_SMS_ENABLED', '1'],
    ['DIDIT_KYC_ARCHIVE_INDEFINITE_CONFIRMED', 'yes'],
    ['PORT', '0'],
    ['PORT', '65536'],
    ['PORT', 'server.sock'],
    ['THROTTLE_TTL_MS', 'NaN'],
    ['THROTTLE_TTL', '0.5'],
    ['THROTTLE_LIMIT', '0'],
    ['THROTTLE_LIMIT', ''],
    ['DATABASE_POOL_MAX', '-1'],
    ['DATABASE_POOL_MAX', '3.5'],
    ['DATABASE_PORT', '70000'],
    ['DATABASE_CONNECTION_TIMEOUT_MS', 'Infinity'],
    ['DATABASE_STATEMENT_TIMEOUT_MS', '0'],
    ['DATABASE_LOCK_TIMEOUT_MS', 'false'],
    ['DATABASE_URL', 'https://user:private-value@example.invalid/db'],
    ['REDIS_URL', 'postgres://user:private-value@example.invalid/db'],
    ['REDIS_PORT', '0'],
    ['BULLMQ_ENABLED', 'yes'],
    ['BULLMQ_ENABLED', true],
    ['STORE_IMPORTS_BULLMQ_ENABLED', 'yes'],
    ['STORE_IMPORTS_BULLMQ_ENABLED', true],
    ['DIDIT_ADMIN_REVIEW_ENABLED', 'yes'],
    ['DIDIT_ADMIN_REVIEW_ENABLED', true],
  ])('rejects invalid %s without showing its value', (key, value) => {
    expect(() => validateRuntimeEnvironment({ [key]: value }, 'api')).toThrow(
      /Invalid runtime configuration:/,
    );
    try {
      validateRuntimeEnvironment({ [key]: value }, 'api');
    } catch (error) {
      expect((error as Error).message).not.toContain('private-value');
    }
  });

  const productionDatabase = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://localhost/db',
  };
  it.each(['api', 'worker'] as const)('checks the SMS transport before enabling SOS on %s', role => {
    const flags = { SAFETY_ADMIN_SMS_ENABLED: 'true' };
    expect(() => validateRuntimeEnvironment(flags, role)).toThrow('MOBISHASTRA_PROFILE_ID');
    expect(() => validateRuntimeEnvironment({
      ...flags, MOBISHASTRA_PROFILE_ID: 'test', MOBISHASTRA_PASSWORD: 'fixture',
      MOBISHASTRA_SENDER_ID: 'test', MOBISHASTRA_PROXY_REQUIRED: 'true',
    }, role)).toThrow('MOBISHASTRA_PROXY_URL');
  });
  it('requires API authentication and cache settings in production', () => {
    expect(() => validateRuntimeEnvironment(productionDatabase, 'api')).toThrow(
      'JWT_SECRET',
    );
    expect(() =>
      validateRuntimeEnvironment(
        { ...productionDatabase, JWT_SECRET: 'fixture' },
        'api',
      ),
    ).toThrow('JWT_REFRESH_SECRET');
    expect(() =>
      validateRuntimeEnvironment(
        {
          ...productionDatabase,
          JWT_SECRET: 'fixture',
          JWT_REFRESH_SECRET: 'fixture-refresh',
        },
        'api',
      ),
    ).toThrow('REDIS_HOST');
  });

  it.each([
    ['DIDIT_WEBHOOK_REQUIRE_SIGNATURE', { DIDIT_WEBHOOK_REQUIRE_SIGNATURE: 'false' }],
    ['DIDIT_WEBHOOK_SECRET', { KYC_PROVIDER: 'didit' }],
    ['DIDIT_WEBHOOK_SECRET', { DIDIT_KYC_ENABLED: 'true', DIDIT_WEBHOOK_SECRET: '  ' }],
    ['REGISTRATION_PHONE_OTP_REQUIRED', { REGISTRATION_PHONE_OTP_REQUIRED: 'false' }],
  ] as const)('rejects unsafe production settings for %s', (key, settings) => {
    expect(() => validateRuntimeEnvironment({ ...productionDatabase, ...settings }, 'api')).toThrow(key);
  });

  it('supports split PostgreSQL settings and does not require API secrets for workers', () => {
    const env = {
      NODE_ENV: 'production',
      DATABASE_HOST: 'localhost',
      DATABASE_USER: 'test',
      DATABASE_PASSWORD: 'fixture',
      DATABASE_NAME: 'db',
      BULLMQ_ENABLED: 'true',
      DATABASE_POOL_MAX: '90',
      TYPEORM_SYNCHRONIZE: 'true',
      PORT: 'ignored',
      THROTTLE_LIMIT: 'ignored',
    };
    expect(validateRuntimeEnvironment(env, 'worker').runtime).toEqual({
      role: 'worker',
      database: { poolMax: 3, synchronize: false },
    });
    expect(() =>
      validateRuntimeEnvironment({ ...env, DATABASE_PASSWORD: '' }, 'worker'),
    ).toThrow('DATABASE_PASSWORD');
  });

  it('fails before worker construction when the worker is disabled', () => {
    expect(() => validateRuntimeEnvironment({}, 'worker')).toThrow(
      'BULLMQ_ENABLED',
    );
    expect(() =>
      validateRuntimeEnvironment({ BULLMQ_ENABLED: 'false' }, 'worker'),
    ).toThrow('BULLMQ_ENABLED');
  });

  it('preserves local opt-in synchronization, never enabling it for production', () => {
    expect(
      validateRuntimeEnvironment({ TYPEORM_SYNCHRONIZE: 'true' }, 'api').runtime
        .database.synchronize,
    ).toBe(true);
    expect(
      validateRuntimeEnvironment(
        {
          ...productionDatabase,
          TYPEORM_SYNCHRONIZE: 'true',
          JWT_SECRET: 'fixture',
          JWT_REFRESH_SECRET: 'fixture-refresh',
          REDIS_HOST: 'localhost',
        },
        'api',
      ).runtime.database.synchronize,
    ).toBe(false);
  });

  it('uses one project-root env file and ignores it in tests, preserving PM2 file-based launches', () => {
    expect(configurationOptions('api', 'production').ignoreEnvFile).toBe(false);
    expect(configurationOptions('worker', 'test').ignoreEnvFile).toBe(true);
    expect(configurationOptions('api', 'development').ignoreEnvFile).toBe(
      false,
    );
    for (const role of ['api', 'worker'] as const) {
      const { envFilePath } = configurationOptions(role, 'development');
      expect(isAbsolute(envFilePath)).toBe(true);
      // On Windows the loader and cwd can use different case for the drive.
      expect(relative(process.cwd(), envFilePath)).toBe('.env');
    }
  });

  it.each(['api', 'worker'] as const)(
    'exposes the typed %s configuration through real Nest injection without I/O',
    async (role) => {
      jest.replaceProperty(process, 'env', {
        NODE_ENV: 'test',
        BULLMQ_ENABLED: 'true',
        PORT: '5210',
      });
      try {
        const module = await Test.createTestingModule({
          imports: [ConfigModule.forRoot(role)],
        }).compile();
        try {
          const config = module.get(ConfigService);
          expect(config.get('PORT')).toBe('5210');
          expect(config.get('runtime.role')).toBe(role);
          expect(config.get('runtime.database.poolMax')).toBe(
            role === 'worker' ? 3 : 10,
          );
          expect(config.get('runtime.http.port')).toBe(
            role === 'worker' ? undefined : 5210,
          );
        } finally {
          await module.close();
        }
      } finally {
        jest.restoreAllMocks();
      }
    },
  );
});
