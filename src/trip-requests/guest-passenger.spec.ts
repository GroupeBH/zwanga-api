import { ValidationPipe } from '@nestjs/common';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { CreateTripRequestDto } from './dto/trip-request.dto';
import { guestRecord } from './guest-passenger';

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

  it('accepts a guest with explicit boolean consent and keeps personal requests unchanged', async () => {
    expect(guestRecord((await parse(guest)).guestPassenger)).toMatchObject({
      name: guest.name, phone: '+243810000000', consentedAt: expect.any(String),
    });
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
