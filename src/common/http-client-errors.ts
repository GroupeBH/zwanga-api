import { Logger } from '@nestjs/common';
import type { RequestHandler } from 'express';

const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const log = new Logger('HttpClientErrors');

// Per process, one minute starting at the first error. No raw paths, query
// strings, request bodies, account identifiers or request headers.
export function clientErrorSummary(
  emit: (line: string) => void = line => log.warn(line),
): RequestHandler {
  const counts = new Map<string, number>();
  let overflow = 0;
  let timer: NodeJS.Timeout | undefined;
  function flush() {
    timer = undefined;
    for (const [group, count] of counts) emit(`HTTP_CLIENT_ERRORS ${group} count=${count}`);
    if (overflow) emit(`HTTP_CLIENT_ERRORS overflow count=${overflow}`);
    counts.clear();
    overflow = 0;
  }

  return (req, res, next) => {
    res.once('finish', () => {
      if (res.statusCode < 400 || res.statusCode >= 500) return;
      const path: unknown = req.route?.path;
      const route = typeof path === 'string' && /^\/[a-zA-Z0-9_/:.-]{0,159}$/.test(path)
        ? path : 'unmatched';
      const method = methods.has(req.method) ? req.method : 'OTHER';
      const group = `status=${res.statusCode} method=${method} route=${route}`;
      if (counts.size >= 128 && !counts.has(group)) overflow++;
      else counts.set(group, (counts.get(group) ?? 0) + 1);
      timer ??= setTimeout(flush, 60_000).unref();
    });
    next();
  };
}
