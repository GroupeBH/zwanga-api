import { format } from 'winston';

// Shared by the real transports and in-memory regression tests; no file or
// console transport is created by importing these factories.
export function applicationLogFormat() {
  return format.combine(
    format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    format.errors({ stack: true }),
    format.splat(),
    format.json(),
  );
}

export function applicationConsoleFormat() {
  return format.combine(
    format.colorize(),
    format.printf(({ timestamp, level, message, context, ...meta }) => {
      const contextStr = context ? `[${String(context)}]` : '';
      const metaStr = Object.keys(meta).length ? JSON.stringify(meta) : '';
      const line = `${String(timestamp)} ${String(level)} ${contextStr} ${String(message)} ${metaStr}`;
      // The ECS metric filter still matches a plain string. Reserve that signal
      // for the SQL-confirmed reconciliation transition, including in metadata.
      if (
        context === 'PaymentReconciliationService' &&
        typeof message === 'string' &&
        /^PAYMENT_REVIEW_REQUIRED paymentId=[\da-f-]{36}, reason=(MISSING_PROVIDER_ORDER|RETRY_LIMIT_REACHED)$/i.test(
          message,
        )
      ) {
        return line;
      }
      return line.replace(
        /PAYMENT_REVIEW_REQUIRED/gi,
        'payment-review-required',
      );
    }),
  );
}
