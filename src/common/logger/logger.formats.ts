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
      // Plain-string CloudWatch filters must ignore markers from URLs, bodies and metadata.
      const trusted = typeof message === 'string' && (
        (context === 'PaymentReconciliationService' &&
          /^PAYMENT_REVIEW_REQUIRED paymentId=[\da-f-]{36}, reason=(MISSING_PROVIDER_ORDER|RETRY_LIMIT_REACHED)$/.test(message)) ||
        (context === 'PaymentReview' &&
          /^PAYMENT_REVIEW_REQUIRED paymentId=[\da-f-]{36}, reason=(FLEXPAY_LATE_SUCCESS|BOOKING_PAYMENT_CONFLICT)$/.test(message)) ||
        (context === 'PawaPayService' && message === 'PAWAPAY_CALLBACK_UNAUTHORIZED') ||
        (context === 'FieldSmsService' &&
          /^FIELD_SMS_REVIEW campaign=[\da-f-]{36} signals=(credentials|amount|credentials,amount)$/.test(message))
      );
      if (trusted) return `${String(timestamp)} ${String(level)} ${contextStr} ${message}`;
      return line.replace(
        /PAYMENT_REVIEW_REQUIRED|PAWAPAY_CALLBACK_UNAUTHORIZED|FIELD_SMS_REVIEW/gi,
        marker => marker.toLowerCase().replace(/_/g, '-'),
      );
    }),
  );
}
