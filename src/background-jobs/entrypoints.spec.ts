import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import {
  HTTP_CODE_METADATA,
  INTERCEPTORS_METADATA,
  PATH_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
} from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { BackgroundJobHandlers } from './jobs.handlers';
import { JOBS } from './jobs.catalog';
import { SmsDeliveryScheduler } from '../sms-marketing/sms-delivery.scheduler';
import { KycEvidenceScheduler } from '../users/kyc-evidence/kyc-evidence.scheduler';
import { ProfileNameReviewScheduler } from '../users/profile-name/profile-name-review.scheduler';
import { BookingSettlementScheduler } from '../bookings/jobs/booking-settlement.scheduler';
import { BookingPaymentWebhookController } from '../bookings/webhooks/booking-payment-webhook.controller';
import { DiditKycWebhookController } from '../users/webhooks/didit-kyc-webhook.controller';
import { BookingsController } from '../bookings/bookings.controller';
import { UsersController } from '../users/users.controller';
import { BookingsModule } from '../bookings/bookings.module';
import { UsersModule } from '../users/users.module';
import { BookingResponseInterceptor } from '../bookings/booking-response.interceptor';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';

describe('explicit scheduling and webhook adapters', () => {
  it('binds every catalog queue to its domain tick without job payloads', async () => {
    const domains = Array.from({ length: 8 }, () => ({
      tick: jest.fn().mockResolvedValue(undefined),
      schedule: jest.fn().mockResolvedValue(undefined),
    }));
    const handlers = new BackgroundJobHandlers(
      ...(domains as [any, any, any, any, any, any, any, any]),
    ).handlers();
    expect(Object.keys(handlers)).toEqual(JOBS.map((job) => job.name));
    expect(JOBS.map((job) => job.every)).toEqual([10000, 60000, 60000, 30000, 300000, 60000, 30000, 10000]);
    for (const name of Object.keys(handlers)) await handlers[name]();
    for (const domain of domains.slice(0, 6)) expect(domain.tick.mock.calls).toEqual([[]]);
    expect(domains[6].tick.mock.calls).toEqual([['bullmq']]);
    expect(domains[6].schedule.mock.calls).toEqual([[]]);
    expect(domains[7].tick.mock.calls).toEqual([[]]);
    domains[0].tick.mockRejectedValue(new Error('failure'));
    await expect(handlers['sms-marketing-v1']()).rejects.toThrow('failure');
  });
  it.each([
    [SmsDeliveryScheduler, '*/10 * * * * *', true],
    [KycEvidenceScheduler, '*/1 * * * *', undefined],
    [ProfileNameReviewScheduler, '*/1 * * * *', true],
  ] as const)(
    'retains cron metadata for %p',
    (scheduler, cronTime, waitForCompletion) => {
      expect(
        Reflect.getMetadata(
          SCHEDULE_CRON_OPTIONS,
          scheduler.prototype.scheduledTick,
        ),
      ).toMatchObject({ cronTime });
      expect(
        Reflect.getMetadata(
          SCHEDULE_CRON_OPTIONS,
          scheduler.prototype.scheduledTick,
        ).waitForCompletion,
      ).toBe(waitForCompletion);
    },
  );
  it('keeps financial repair API-owned, with its five-minute interval and propagated errors', async () => {
    const domain = {
      reconcileTokenTripSettlements: jest
        .fn()
        .mockResolvedValue({ repaired: 0 }),
    };
    const scheduler = new BookingSettlementScheduler(domain as any);
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, scheduler.reconcile).cronTime,
    ).toBe('*/5 * * * *');
    await scheduler.reconcile();
    expect(domain.reconcileTokenTripSettlements).toHaveBeenCalledTimes(1);
    domain.reconcileTokenTripSettlements.mockRejectedValue(
      new Error('lease lost'),
    );
    await expect(scheduler.reconcile()).rejects.toThrow('lease lost');
  });
  it.each([
    [
      BookingPaymentWebhookController,
      'handleFlexPayCallback',
      'bookings',
      'flexpay/callback',
      120,
      BookingsModule,
      BookingsController,
    ],
    [
      DiditKycWebhookController,
      'handleDiditKycWebhook',
      'users',
      'kyc/didit/webhook',
      60,
      UsersModule,
      UsersController,
    ],
  ] as const)(
    'retains routes/public marker/throttle and registers the webhook only once: %p',
    (controller, name, prefix, path, limit, module, previous) => {
      const handler = controller.prototype[name];
      expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe(prefix);
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
        RequestMethod.POST,
      );
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);
      expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(
        limit,
      );
      expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60000);
      expect(
        Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, module),
      ).toContain(controller);
      expect(previous.prototype[name]).toBeUndefined();
    },
  );
  it('forwards raw Didit signature headers/body and rejects an unsuccessful verification', async () => {
    const domain = {
      handleWebhook: jest.fn().mockResolvedValue({ received: true }),
    };
    const controller = new DiditKycWebhookController(domain as any);
    const headers = { 'x-signature-v2': 'test-signature' },
      body = { session_id: 'session' };
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, controller.handleDiditKycWebhook),
    ).toBe(200);
    expect(await controller.handleDiditKycWebhook(headers, body)).toEqual({
      received: true,
    });
    expect(domain.handleWebhook).toHaveBeenCalledWith(headers, body);
    domain.handleWebhook.mockRejectedValue(new Error('invalid signature'));
    await expect(
      controller.handleDiditKycWebhook(headers, body),
    ).rejects.toThrow('invalid signature');
  });
  it('retains the booking response filter and delegates FlexPay verification without acknowledging first', async () => {
    const domain = {
      handleFlexPayCallback: jest
        .fn()
        .mockRejectedValue(new Error('unverified')),
    };
    const controller = new BookingPaymentWebhookController(domain as any);
    expect(
      Reflect.getMetadata(
        INTERCEPTORS_METADATA,
        BookingPaymentWebhookController,
      ),
    ).toEqual([BookingResponseInterceptor]);
    const dto = { orderNumber: 'order', reference: 'booking' };
    await expect(controller.handleFlexPayCallback(dto)).rejects.toThrow(
      'unverified',
    );
    expect(domain.handleFlexPayCallback).toHaveBeenCalledWith(dto);
  });
});
