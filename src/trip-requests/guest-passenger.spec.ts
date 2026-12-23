import { createHash } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { CreateTripRequestDto } from './dto/trip-request.dto';
import { guestRecord, newGuestRecord } from './guest-passenger';

describe('guest passenger HTTP body', () => {
  const pipe = new ValidationPipe({
    whitelist: true, forbidNonWhitelisted: true, transform: true,
    transformOptions: { enableImplicitConversion: true },
  });
  const parse = (guestPassenger?: unknown): Promise<CreateTripRequestDto> => pipe.transform({
    departureLocation: 'Départ test', arrivalLocation: 'Arrivée test',
    departureDateMin: '2035-03-01T10:00:00Z', departureDateMax: '2035-03-01T10:30:00Z',
    vehicleType: VehicleType.CAR,
    ...(guestPassenger !== undefined ? { guestPassenger } : {}),
  }, { type: 'body', metatype: CreateTripRequestDto });
  const guest = { name: 'Béa Test', phone: '0810000000', consent: true };

  it('only accepts new contacts when enabled with a valid origin and authorized prefix', () => {
    const input = { ...guest, consent: true as const };
    const config = (origin: string) => ({ get: (name: string) =>
      ({ GUEST_RIDES_ENABLED: 'true', ZWANGA_PUBLIC_WEB_URL: origin })[name] }) as any;
    expect(newGuestRecord(undefined)).toBeNull();
    expect(() => newGuestRecord(undefined, input)).toThrow(expect.objectContaining({ status: 503 }));
    for (const origin of ['http://example.org', 'https://example.org/path', 'invalid']) {
      expect(() => newGuestRecord(config(origin), input)).toThrow(expect.objectContaining({ status: 503 }));
    }
    const enabled = config('https://example.org');
    expect(newGuestRecord(enabled, input)).toMatchObject({ phone: '+243810000000' });
    expect(() => newGuestRecord(enabled, { ...input, phone: '+33100000000' }))
      .toThrow(expect.objectContaining({ status: 400 }));
  });

  it('limits local guest SMS to the consented recipient on a local development database for one day', () => {
    const input = { ...guest, consent: true as const };
    const settings = {
      GUEST_RIDES_ENABLED: 'local-sms', NODE_ENV: 'development', DATABASE_HOST: 'localhost',
      GUEST_RIDES_TEST_PHONE_SHA256: createHash('sha256').update('+243810000000').digest('hex'),
      GUEST_RIDES_TEST_SINCE: new Date().toISOString(), GUEST_RIDES_TEST_WEB_URL: 'http://127.0.0.1:3100',
    };
    const config = (override = {}) => ({ get: (name: string) => ({ ...settings, ...override })[name] }) as any;
    expect(newGuestRecord(config(), input)).toMatchObject({ phone: '+243810000000' });
    expect(() => newGuestRecord(config(), { ...input, phone: '0810000001' }))
      .toThrow(expect.objectContaining({ status: 400 }));
    for (const override of [
      { NODE_ENV: 'production' }, { DATABASE_HOST: 'db' }, { DATABASE_URL: 'postgres://db' },
      { GUEST_RIDES_TEST_PHONE_SHA256: '' }, { GUEST_RIDES_TEST_SINCE: '2000-01-01' },
      { GUEST_RIDES_TEST_WEB_URL: '' }, { GUEST_RIDES_TEST_WEB_URL: 'http://example.org' },
    ]) {
      expect(() => newGuestRecord(config(override), input)).toThrow(expect.objectContaining({ status: 503 }));
      expect(newGuestRecord(config(override))).toBeNull();
    }
  });

  it('accepts a guest with explicit boolean consent and keeps personal requests unchanged', async () => {
    const first = guestRecord((await parse(guest)).guestPassenger);
    expect(first).toMatchObject({
      name: guest.name, phone: '+243810000000', consentedAt: expect.any(String),
      guestId: expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    expect(guestRecord((await parse(guest)).guestPassenger)?.guestId).not.toBe(first?.guestId);
    expect(guestRecord((await parse()).guestPassenger)).toBeNull();
  });

  it.each([false, undefined, null, 1, 'true', 'false'])('does not coerce consent %p', async consent => {
    await expect(parse({ ...guest, consent })).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a forged account, missing phone and malformed objects', async () => {
    for (const invalid of [null, [], { ...guest, passengerId: 'not-the-organizer' }, { ...guest, phone: undefined }])
      await expect(parse(invalid)).rejects.toMatchObject({ status: 400 });
  });
});
