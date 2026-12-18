import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { RedisService } from '../common/services/redis.service';
import { EXPORT_DEADLINE_MS, MAX_ACTIVE_EXPORTS } from './streaming-export';

// A delayed close must not free a new download that inherited an expired slot.
const RELEASE = `
  if redis.call('GET', KEYS[1]) == ARGV[1] then
    return redis.call('DEL', KEYS[1])
  end
  return 0
`;

@Injectable()
export class ExportConcurrencyInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const response = context.switchToHttp().getResponse<Response>();
    const token = randomUUID();
    const client = this.redis.getClient();
    let key: string | undefined;
    try {
      for (let index = 0; index < MAX_ACTIVE_EXPORTS; index++) {
        const slot = 'admin:exports:v1:' + index;
        if (
          await client.set(slot, token, {
            NX: true,
            PX: EXPORT_DEADLINE_MS + 10_000,
          })
        ) {
          key = slot;
          break;
        }
      }
    } catch {
      throw new ServiceUnavailableException(
        'Contrôle des exports indisponible. Réessayez plus tard.',
      );
    }
    if (!key) {
      throw new ServiceUnavailableException({
        code: 'EXPORT_BUSY',
        message:
          'Deux exports sont déjà en cours. Réessayez dans quelques instants.',
      });
    }

    const slot = key;
    const release = () => {
      response.off('close', release);
      response.off('finish', release);
      // If Redis is unavailable the bounded lease expires on its own.
      void client
        .eval(RELEASE, { keys: [slot], arguments: [token] })
        .catch(() => undefined);
    };
    // Nest can emit a StreamableFile before the first page has been written.
    // Hold the lease until the HTTP response ends, including disconnects.
    response.once('close', release);
    response.once('finish', release);
    if (response.destroyed || response.writableEnded) {
      release();
      throw new ServiceUnavailableException('Téléchargement interrompu.');
    }
    return next.handle();
  }
}
