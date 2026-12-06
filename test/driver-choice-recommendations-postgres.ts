import { DataSource } from 'typeorm';
import { User } from '../src/users/entities/user.entity';
import { Trip, TripStatus } from '../src/trips/entities/trip.entity';
import {
  Booking,
  BookingStatus,
} from '../src/bookings/entities/booking.entity';
import { VehicleType } from '../src/vehicles/entities/vehicle.entity';
import {
  findDriverChoices,
  validateTargetDriver,
} from '../src/trip-requests/driver-choices';
import { TripRequestsService } from '../src/trip-requests/trip-requests.service';
import { TripRequest } from '../src/trip-requests/entities/trip-request.entity';

// Registered in the disposable loopback cluster; never uses application data or sends alerts.
export function driverChoiceRecommendationTests(
  get: () => {
    source: DataSource;
    driver: (longitude?: number) => Promise<{ user: User }>;
    passenger: () => Promise<User>;
    editor: () => TripRequestsService;
  },
) {
  const at = (hours: number) => new Date(Date.now() + hours * 3600000);
  const query = {
    latitude: -4.3,
    longitude: 15.31,
    vehicleType: VehicleType.CAR,
    seats: 1,
  };
  const tripData = (driverId: string) => ({
    driverId,
    departureLocation: 'Fixture',
    arrivalLocation: 'Fixture',
    departureDate: at(-24),
    departurePoint: { type: 'Point' as const, coordinates: [15.31, -4.3] },
    totalSeats: 4,
    availableSeats: 4,
    pricePerSeat: 1000,
    status: TripStatus.COMPLETED,
    completedAt: at(-23),
  });

  it('driver recommendations rank previous transport, then real sector activity, then distance', async () => {
    const { source, driver, passenger } = get();
    const closest = await driver(),
      active = await driver(15.32),
      known = await driver(15.33);
    const owner = await passenger(),
      other = await passenger();
    const carry = async (
      driverId: string,
      passengerId: string,
      patch: Partial<Trip> = {},
      completed = true,
    ) => {
      const trip = await source
        .getRepository(Trip)
        .save({ ...tripData(driverId), ...patch });
      await source.getRepository(Booking).save({
        tripId: trip.id,
        passengerId,
        status: completed ? BookingStatus.COMPLETED : BookingStatus.ACCEPTED,
        pickedUp: completed,
        droppedOff: completed,
      });
      return trip;
    };
    await carry(known.user.id, owner.id);
    const shared = await carry(active.user.id, other.id);
    await source.getRepository(Booking).save({
      tripId: shared.id,
      passengerId: owner.id,
      status: BookingStatus.CANCELLED,
      pickedUp: false,
      droppedOff: false,
    });
    await carry(active.user.id, other.id);
    await carry(active.user.id, other.id, { completedAt: at(-24 * 31) }); // too old
    await carry(active.user.id, other.id, {
      departurePoint: { type: 'Point', coordinates: [16, -4.3] },
    }); // outside sector
    await carry(active.user.id, other.id, {}, false); // no actual dropoff
    await source.getRepository(Trip).save(tripData(active.user.id)); // empty completed trip
    const choices = await findDriverChoices(source.manager, owner.id, query);
    expect(choices.map((item) => item.id)).toEqual([
      known.user.id,
      active.user.id,
      closest.user.id,
    ]);
    expect(choices[0]).toMatchObject({
      hasTransportedPassenger: true,
      sectorTripCount: 1,
    });
    expect(choices[1]).toMatchObject({
      hasTransportedPassenger: false,
      sectorTripCount: 2,
    });
    expect(choices[2]).toMatchObject({
      hasTransportedPassenger: false,
      sectorTripCount: 0,
    });
    const stranger = await passenger();
    expect(
      (await findDriverChoices(source.manager, stranger.id, query)).map(
        (item) => item.id,
      ),
    ).toEqual([active.user.id, known.user.id, closest.user.id]);
  });

  it('driver recommendations check the requested future slot and return a structured unavailable error', async () => {
    const { source, driver, passenger } = get();
    const d = await driver(),
      owner = await passenger();
    await source.getRepository(Trip).save({
      ...tripData(d.user.id),
      status: TripStatus.PENDING,
      departureDate: at(6),
      estimatedArrivalDate: at(7),
      completedAt: undefined,
    });
    expect(
      (await findDriverChoices(source.manager, owner.id, query)).map(
        (item) => item.id,
      ),
    ).toEqual([d.user.id]);
    const occupied = {
      ...query,
      departureDateMin: at(6).toISOString(),
      departureDateMax: at(6.5).toISOString(),
    };
    expect(await findDriverChoices(source.manager, owner.id, occupied)).toEqual(
      [],
    );
    await expect(
      validateTargetDriver(source.manager, owner.id, d.user.id, occupied),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TARGET_DRIVER_UNAVAILABLE' },
    });
    await expect(
      validateTargetDriver(source.manager, owner.id, d.user.id, {
        ...query,
        departureDateMin: at(12).toISOString(),
        departureDateMax: at(12.5).toISOString(),
      }),
    ).resolves.toBeUndefined();
  });

  it('driver recommendations also gate actual creation: occupied target creates nothing and never broadcasts', async () => {
    const { source, driver, passenger, editor } = get();
    const d = await driver(),
      owner = await passenger(),
      edits = editor();
    const notify = jest
      .spyOn(edits as any, 'notifyDriversAboutTripRequest')
      .mockResolvedValue(undefined);
    await source.getRepository(Trip).save({
      ...tripData(d.user.id),
      status: TripStatus.PENDING,
      departureDate: at(6),
      estimatedArrivalDate: at(7),
      completedAt: undefined,
    });
    const payload = {
      departureLocation: 'Rue test A',
      arrivalLocation: 'Rue test B',
      departureCoordinates: [15.31, -4.3] as [number, number],
      arrivalCoordinates: [15.32, -4.3] as [number, number],
      departureReference: 'Portail test',
      arrivalReference: 'Entree test',
      departureDateMin: at(6).toISOString(),
      departureDateMax: at(6.5).toISOString(),
      vehicleType: VehicleType.CAR,
      maxPricePerSeat: 2500,
    };
    await expect(
      edits.create(owner.id, { ...payload, targetDriverId: d.user.id }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TARGET_DRIVER_UNAVAILABLE' },
    });
    expect(await source.getRepository(TripRequest).count()).toBe(0);
    expect(notify).not.toHaveBeenCalled();
    const created = await edits.create(owner.id, payload); // separate explicit non-targeted command
    expect(created.targetDriverId).toBeNull();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(created.maxPricePerSeat).toEqual('2500.00');
    expect(created.departureReference).toBe('Portail test');
    expect(created.departureDateMin.toISOString()).toBe(
      payload.departureDateMin,
    );
  });
}
