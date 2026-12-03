import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';
import { resolve } from 'node:path';
import { validateRuntimeEnvironment, type RuntimeRole } from './runtime.config';

export function configurationOptions(
  role: RuntimeRole,
  nodeEnv = process.env.NODE_ENV,
) {
  return {
    isGlobal: true,
    // Both src/config and dist/config resolve to the same project root.
    // Keep file-based PM2 launches compatible; ECS injects its environment.
    // Tests must never inherit a developer's .env.
    envFilePath: resolve(__dirname, '../../.env'),
    ignoreEnvFile: nodeEnv === 'test',
    validate: (env: Record<string, unknown>) =>
      validateRuntimeEnvironment(env, role),
  };
}

@Module({})
export class ConfigModule {
  static forRoot(role: RuntimeRole): DynamicModule {
    return {
      module: ConfigModule,
      imports: [NestConfigModule.forRoot(configurationOptions(role))],
      exports: [NestConfigModule],
    };
  }
}
