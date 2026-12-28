import { ValidationPipe } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DriverPresenceDto } from './dispatch.dto';
import { CreateTripRequestDto } from '../dto/trip-request.dto';
import { CreateTripDto } from '../../trips/dto/trip.dto';
import { VehicleType } from '../../vehicles/entities/vehicle.entity';

const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
const route = {
  departureLocation: 'Goma',
  arrivalLocation: 'Bukavu',
  departureCoordinates: [29.22, -1.68],
  arrivalCoordinates: [28.85, -2.5],
};
const from = new Date(Date.now() + 3600000).toISOString();
const until = new Date(Date.now() + 7200000).toISOString();

describe('compatibility of ride inputs', () => {
  for (const [name, metatype, details] of [
    [
      'request',
      CreateTripRequestDto,
      {
        departureDateMin: from,
        departureDateMax: until,
        vehicleType: VehicleType.CAR,
      },
    ],
    [
      'publication',
      CreateTripDto,
      { departureDate: from, totalSeats: 2, pricePerSeat: 3000 },
    ],
  ] as const) {
    const parse = (input: object) =>
      pipe.transform(
        { ...route, ...details, ...input },
        { type: 'body', metatype },
      );
    it.each([
      {},
      { departureReference: null, arrivalReference: null },
      { departureReference: ' ', arrivalReference: '' },
      { departureReference: 'Portail', arrivalReference: 'Marché' },
    ])(name + ' accepts optional landmarks %#', async (input) => {
      await expect(parse(input)).resolves.toMatchObject({ ...route, ...input });
    });
    it(
      name +
        ' rejects incomplete coordinates and empty places even with a landmark',
      async () => {
        await expect(
          parse({ departureCoordinates: [29], departureReference: 'Portail' }),
        ).rejects.toThrow();
        await expect(
          parse({ arrivalLocation: '', arrivalReference: 'Marché' }),
        ).rejects.toThrow();
      },
    );
  }
  const presence = (available: unknown) =>
    pipe.transform(
      {
        available,
        vehicleId: randomUUID(),
        seats: 1,
        latitude: -1.68,
        longitude: 29.22,
      },
      { type: 'body', metatype: DriverPresenceDto },
    );
  it.each(['false', 'true', 0, 1, null])(
    'does not coerce a presence decision %p',
    async (value) => {
      await expect(presence(value)).rejects.toThrow();
    },
  );
  it('accepts both legacy JSON boolean choices', async () => {
    await expect(presence(false)).resolves.toMatchObject({ available: false });
    await expect(presence(true)).resolves.toMatchObject({ available: true });
  });
});
