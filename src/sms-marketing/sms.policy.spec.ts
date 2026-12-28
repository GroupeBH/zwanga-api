import { sendRetentionWhatsapp, whatsappTemplate } from './retention.policy';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { SmsEstimateDto } from './sms.dto';
import { SmsMarketingConfig } from './sms.config';
import {
  inSendingWindow,
  maskPhone,
  optOutCode,
  permissions,
  renderSms,
  smsLength,
  validateMessage,
} from './sms.policy';
import {
  marketingResult,
  MobishastraMarketingTransport,
} from './mobishastra-marketing.transport';
import { HttpService } from '@nestjs/axios';
import type { AxiosRequestConfig } from 'axios';
import { of, throwError } from 'rxjs';
import { safeRequestError, safeRequestPath } from '../common/safe-request-log';

describe('SMS policies (no provider traffic)', () => {
  it('retention template is locked and ambiguous WhatsApp responses are never retried', async () => {
    const c = new SmsMarketingConfig(
      new ConfigService({
        RETENTION_ENABLED: 'true',
        MOBILE_OPERATIONS_ENABLED: 'true',
        SMS_MARKETING_LINK_HOST: 'example.test',
        SMS_MARKETING_OPT_OUT_BASE_URL: 'https://example.test/s/',
        RETENTION_WHATSAPP_APPROVED: 'true',
        RETENTION_WHATSAPP_LANGUAGE: 'fr',
        RETENTION_WHATSAPP_TEXT: 'Bonjour',
        RETENTION_WHATSAPP_TEMPLATE: 'retour',
        RETENTION_WHATSAPP_API_VERSION: 'v1.0',
        RETENTION_WHATSAPP_PHONE_ID: '123456',
        RETENTION_WHATSAPP_TOKEN: 'simulated',
      }),
    );
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('simulated'));
    try {
      expect(whatsappTemplate(c)?.message).toBe('Bonjour');
      expect(
        (await sendRetentionWhatsapp(c, '+243900000001', 'Edited' + c.suffix()))
          .accepted,
      ).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      const result = await sendRetentionWhatsapp(
        c,
        '+243900000001',
        'Bonjour' + c.suffix(),
      );
      expect(result).toEqual({
        accepted: false,
        code: 'PROVIDER_NOT_CONFIRMED',
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = fetchMock.mock.calls[0][1]?.body;
      if (typeof body !== 'string') throw new Error('Expected a JSON body');
      const payload = JSON.parse(body) as {
        template: {
          name: string;
          components: { parameters: { text: string }[] }[];
        };
      };
      expect(payload.template.name).toBe('retour');
      expect(payload.template.components[0].parameters[0].text).toBe(
        c.baseUrl + 'Ab3dE9xK',
      );
    } finally {
      fetchMock.mockRestore();
    }
  });
  it.each([
    ['a'.repeat(160), 'gsm', 160, 1],
    ['a'.repeat(161), 'gsm', 161, 2],
    ['€', 'gsm', 2, 1],
    ['éèàùÉ', 'gsm', 5, 1],
    ['ê' + 'a'.repeat(70), 'unicode', 71, 2],
    ['🚗', 'unicode', 2, 1],
    ['', 'gsm', 0, 0],
  ])('counts the admin GSM/UTF16 case %s', (text, encoding, units, segments) =>
    expect(smsLength(String(text))).toEqual({ encoding, units, segments }),
  );
  it('renders an absent, long, accented or escaped name without stray spaces', () => {
    expect(renderSms('Bonjour {prenom},', null, ' Stop')).toBe('Bonjour, Stop');
    expect(renderSms('Salut {PRENOM} !', ' Émilie Dupont', '')).toBe(
      'Salut Émilie!',
    );
    expect(renderSms('{prenom}', 'a'.repeat(30), '')).toBe('a'.repeat(20));
    expect(renderSms('{prenom}', '\\1', '')).toBe('\\1');
    expect(renderSms('{prenom}', '😀'.repeat(25), '')).toBe('😀'.repeat(10));
    expect(() =>
      validateMessage(
        'Bonjour {prenom} !',
        ' Stop SMS: https://z.test/s/Ab3dE9xK',
      ),
    ).not.toThrow();
  });
  it('validates unknown or malformed placeholders and worst-case personalization', () => {
    for (const text of [
      '',
      ' ',
      '{ville}',
      '{x1}',
      '{prenom',
      'a'.repeat(161),
      'Bonjour {prenom}' + 'a'.repeat(100),
    ])
      expect(() => validateMessage(text, '')).toThrow();
    expect(() => validateMessage('Bonjour {prenom}', '')).not.toThrow();
  });
  it.each([
    ['2026-11-27T06:59:59Z', false],
    ['2026-11-27T07:00:00Z', true],
    ['2026-11-27T18:59:59Z', true],
    ['2026-11-27T19:00:00Z', false],
  ])('uses Kinshasa, not the host timezone: %s', (date, open) =>
    expect(inSendingWindow(new Date(date), '08:00', '20:00')).toBe(open),
  );
  it('uses random base62 eight-character bearer codes', () => {
    const codes = Array.from({ length: 10000 }, optOutCode);
    expect(new Set(codes).size).toBe(10000);
    expect(codes.every((c) => /^[0-9A-Za-z]{8}$/.test(c))).toBe(true);
  });
  it.each(['passenger', 'driver', 'unknown'])('denies public role %s', (role) =>
    expect(permissions(role)).toEqual([]),
  );
  it('separates marketer edit rights from send and opt-out rights', () => {
    expect(permissions('marketer')).toEqual(['sms.read', 'sms.write']);
    expect(permissions('admin')).toHaveLength(4);
    expect(permissions('super_admin')).toHaveLength(4);
  });
  it('defaults off, has no implicit sender/short domain or approval', () => {
    const config = new SmsMarketingConfig(
      new ConfigService({ MOBISHASTRA_SENDER_ID: 'OTP' }),
    );
    expect(config.enabled).toBe(false);
    expect(config.sender).toBeNull();
    expect(config.baseUrl).toBeNull();
    expect(config.approved).toBe(false);
    expect(() => config.assertEnabled()).toThrow();
  });
  it('enables admin access independently of provider approval and real sending', async () => {
    const config = new SmsMarketingConfig(
      new ConfigService({
        SMS_MARKETING_ENABLED: 'true',
        SMS_MARKETING_PROVIDER_CONFIRMED: 'false',
        SMS_MARKETING_SENDER_ID: '',
        SMS_MARKETING_OPT_OUT_BASE_URL: '',
        SMS_MARKETING_LINK_HOST: '',
      }),
    );
    const get = jest.fn();
    const transport = new MobishastraMarketingTransport(config, {
      get,
    } as unknown as HttpService);
    expect(config.enabled).toBe(true);
    expect(() => config.assertEnabled()).not.toThrow();
    expect(permissions('admin')).toContain('sms.send');
    expect(permissions('super_admin')).toContain('sms.send');
    expect(config.approved).toBe(false);
    expect(transport.configured()).toBe(false);
    expect(await transport.send('+243900000001', 'Test')).toEqual({
      accepted: false,
      code: 'PROVIDER_NOT_CONFIRMED',
    });
    expect(get).not.toHaveBeenCalled();
  });
  it.each([
    'http://zwanga.test/s/',
    'https://evil.test/s/',
    'https://zwanga.test/s/?x=',
    'https://u:p@zwanga.test/s/',
  ])('refuses an unapproved/unsafe link: %s', (url) => {
    expect(
      new SmsMarketingConfig(
        new ConfigService({
          SMS_MARKETING_LINK_HOST: 'zwanga.test',
          SMS_MARKETING_OPT_OUT_BASE_URL: url,
        }),
      ).baseUrl,
    ).toBeNull();
  });
  it('masks phone and bearer paths in logs and errors', () => {
    expect(maskPhone('+243900000001')).not.toContain('900000001');
    const req = { url: '/api/v1/sms/s/Ab3dE9xK?phone=secret' };
    expect(safeRequestPath(req)).toBe('/api/v1/sms/s/[redacted]');
    expect(
      safeRequestError('Failure ' + req.url + ' Ab3dE9xK', req),
    ).not.toContain('Ab3dE9xK');
  });
  it('requires a nested audience and rejects malformed dates/phones', async () => {
    expect(
      (await validate(plainToInstance(SmsEstimateDto, { message: 'Hello' })))
        .length,
    ).toBeGreaterThan(0);
    expect(
      (
        await validate(
          plainToInstance(SmsEstimateDto, {
            message: 'Hello',
            audience: { signedUpFrom: '2026-02-30', phones: ['abc'] },
          }),
        )
      ).length,
    ).toBeGreaterThan(0);
  });
});
describe('Mobishastra marketing result and confidentiality', () => {
  it.each(['000', '000 - Send Successful', 'Send Successful'])(
    'confirms only an exact documented success: %s',
    (body) => expect(marketingResult(200, body)).toEqual({ accepted: true }),
  );
  it.each([
    '',
    '000 - Send Successful SECRET',
    '000 - error',
    '<html>Send Successful</html>',
  ])('does not infer acceptance: %s', (body) =>
    expect(marketingResult(200, body)).toEqual({
      accepted: false,
      code: 'PROVIDER_NOT_CONFIRMED',
    }),
  );
  it.each([
    ['No More Credits', 'INSUFFICIENT_CREDITS'],
    ['001 - Invalid Receiver', 'INVALID_NUMBER'],
    ['012 - Sender Id more than 13 Chars', 'SENDER_NOT_APPROVED'],
    ['006', 'OPERATOR_REJECTED'],
    ['013', 'PROVIDER_UNAVAILABLE'],
  ])('maps documented response %s', (body, code) =>
    expect(marketingResult(200, body)).toEqual({ accepted: false, code }),
  );
  const config = (overrides: Record<string, unknown> = {}) => {
    const values = {
      SMS_MARKETING_PROVIDER_CONFIRMED: 'true',
      SMS_MARKETING_SENDER_ID: 'ZWANGA',
      SMS_MARKETING_LINK_HOST: 'zwanga.test',
      SMS_MARKETING_OPT_OUT_BASE_URL: 'https://zwanga.test/s/',
      MOBISHASTRA_PROFILE_ID: 'synthetic-profile',
      MOBISHASTRA_PASSWORD: 'synthetic-secret',
      MOBISHASTRA_PROXY_URL: 'http://127.0.0.1:13128',
      NODE_ENV: 'test',
      ...overrides,
    };
    // No ConfigService.set(): it also changes process.env across test cases.
    return new SmsMarketingConfig({
      get: (name: string) => values[name],
    } as ConfigService);
  };
  it.each(['development', 'test'])(
    'allows explicitly authorized direct traffic in %s only',
    async (mode) => {
      const c = config({
        NODE_ENV: mode,
        MOBISHASTRA_PROXY_URL: '',
        MOBISHASTRA_PROXY_REQUIRED: 'false',
      });
      const response = of({ status: 200, data: '000' });
      const http = {
        get: jest.fn<typeof response, [string, AxiosRequestConfig]>(
          () => response,
        ),
      };
      const transport = new MobishastraMarketingTransport(
        c,
        http as unknown as HttpService,
      );
      try {
        expect(transport.configured()).toBe(true);
        expect(await transport.send('+243900000001', 'Test')).toEqual({
          accepted: true,
        });
        expect(http.get).toHaveBeenCalledTimes(1);
        expect(http.get.mock.calls[0][1]).toMatchObject({
          proxy: false,
          maxRedirects: 0,
        });
        const agent = http.get.mock.calls[0][1].httpsAgent;
        expect(agent.options.proxyEnv).toEqual({});
        expect(agent.options.rejectUnauthorized).toBe(true);
      } finally {
        transport.onModuleDestroy();
      }
    },
  );
  it.each(['production', 'staging', undefined])(
    'never permits proxy-free marketing in %s even with the local opt-in',
    async (mode) => {
      const c = config({
        NODE_ENV: mode,
        MOBISHASTRA_PROXY_URL: '',
        MOBISHASTRA_PROXY_REQUIRED: 'false',
      });
      const http = { get: jest.fn() };
      const transport = new MobishastraMarketingTransport(
        c,
        http as unknown as HttpService,
      );
      expect(transport.configured()).toBe(false);
      expect(await transport.send('+243900000001', 'Test')).toEqual({
        accepted: false,
        code: 'PROVIDER_NOT_CONFIRMED',
      });
      expect(http.get).not.toHaveBeenCalled();
    },
  );
  it('requires explicit direct-local opt-in and never falls back from an invalid proxy', () => {
    const c = config({ MOBISHASTRA_PROXY_URL: '' });
    const transport = new MobishastraMarketingTransport(c, {} as HttpService);
    expect(transport.configured()).toBe(false);
    const invalidProxy = new MobishastraMarketingTransport(
      config({
        MOBISHASTRA_PROXY_REQUIRED: 'false',
        MOBISHASTRA_PROXY_URL: 'http://public.example.test:3128',
      }),
      {} as HttpService,
    );
    expect(invalidProxy.configured()).toBe(false);
  });
  it('bounds requests and does not retry or leak an ambiguous error', async () => {
    const http = {
      get: jest.fn((_url: string, _options: AxiosRequestConfig) =>
        throwError(() => new Error('synthetic-secret +243900000001 message')),
      ),
    };
    const transport = new MobishastraMarketingTransport(
      config(),
      http as unknown as HttpService,
    );
    try {
      expect(await transport.send('+243900000001', 'Hello')).toEqual({
        accepted: false,
        code: 'PROVIDER_NOT_CONFIRMED',
      });
      expect(http.get).toHaveBeenCalledTimes(1);
      expect(http.get.mock.calls[0][1]).toMatchObject({
        maxRedirects: 0,
        proxy: undefined,
        httpsAgent: expect.objectContaining({
          options: expect.objectContaining({
            proxyEnv: { https_proxy: 'http://127.0.0.1:13128' },
            lookup: expect.any(Function),
            rejectUnauthorized: true,
          }),
        }),
        timeout: 10000,
      });
    } finally {
      transport.onModuleDestroy();
    }
  });
  it('does not invent Unicode transport options from an incomplete PDF', async () => {
    const http = { get: jest.fn(() => of({ status: 200, data: '000' })) };
    const transport = new MobishastraMarketingTransport(
      config(),
      http as unknown as HttpService,
    );
    expect(await transport.send('+243900000001', 'déjà')).toEqual({
      accepted: false,
      code: 'SMS_ENCODING_UNCONFIRMED',
    });
    expect(http.get).not.toHaveBeenCalled();
    transport.onModuleDestroy();
  });
  it('does not submit more than one GSM segment composed of extension characters', async () => {
    const http = { get: jest.fn() };
    const transport = new MobishastraMarketingTransport(
      config(),
      http as unknown as HttpService,
    );
    expect(await transport.send('+243900000001', '^'.repeat(81))).toEqual({
      accepted: false,
      code: 'SMS_ENCODING_UNCONFIRMED',
    });
    expect(http.get).not.toHaveBeenCalled();
    transport.onModuleDestroy();
  });
});
