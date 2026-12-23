import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import {
  TripRequest,
  TripRequestStatus,
} from '../trip-requests/entities/trip-request.entity';
import {
  DriverOffer,
  DriverOfferStatus,
} from '../trip-requests/entities/driver-offer.entity';
import { TripRequestsService } from '../trip-requests/trip-requests.service';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { VehicleType } from '../vehicles/entities/vehicle.entity';
import { AdminService } from './admin.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'admin trip request lifecycle on isolated PostgreSQL',
  () => {
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource,
      admin: User,
      passenger: User,
      driver: User,
      service: AdminService;
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({ entities: typeOrmEntities });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      // The dispatch table is maintained by raw SQL migrations, outside TypeORM entities.
      await db.query(`CREATE TABLE trip_request_dispatch_offers (
      "requestId" uuid NOT NULL REFERENCES trip_requests(id), status varchar(16) NOT NULL
    )`);
      const users = db.getRepository(User);
      [admin, passenger, driver] = await users.save(
        [UserRole.ADMIN, UserRole.PASSENGER, UserRole.DRIVER].map((role) => ({
          firstName: 'Synthetic',
          lastName: 'Test',
          status: UserStatus.ACTIVE,
          isActive: true,
          role,
        })),
      );
      const repositories = {
        tripRequestRepository: db.getRepository(TripRequest),
        driverOfferRepository: db.getRepository(DriverOffer),
      };
      const tripRequestsService = Object.assign(
        Object.create(TripRequestsService.prototype),
        repositories,
        {
          logger: { log: jest.fn() },
          findOne: (id: string) =>
            repositories.tripRequestRepository.findOneByOrFail({ id }),
        },
      );
      service = Object.assign(
        Object.create(AdminService.prototype),
        repositories,
        {
          userRepository: users,
          tripRequestsService,
          logger: { warn: jest.fn() },
        },
      );
    }, 120000);
    afterAll(() => cluster.stop(), 40000);

    it('requires cancellation, closes pending offers and keeps the request and offers in storage', async () => {
      const requests = db.getRepository(TripRequest);
      const offers = db.getRepository(DriverOffer);
      const request = await requests.save(
        requests.create({
          passengerId: passenger.id,
          status: TripRequestStatus.OFFERS_RECEIVED,
          departureLocation: 'Synthetic departure',
          arrivalLocation: 'Synthetic arrival',
          departurePoint: { type: 'Point', coordinates: [15.31, -4.3] },
          arrivalPoint: { type: 'Point', coordinates: [15.32, -4.3] },
          departureDateMin: new Date(),
          departureDateMax: new Date(Date.now() + 3600000),
          numberOfSeats: 1,
          maxPricePerSeat: 1000,
          vehicleType: VehicleType.CAR,
        }),
      );
      const offer = await offers.save({
        tripRequestId: request.id,
        driverId: driver.id,
        pricePerSeat: 800,
        proposedDepartureDate: new Date(),
        availableSeats: 1,
        status: DriverOfferStatus.PENDING,
      });
      await expect(
        service.deleteTripRequest(request.id, passenger.id),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        service.deleteTripRequest(request.id, admin.id),
      ).rejects.toMatchObject({ status: 409 });
      await db.query(
        `INSERT INTO trip_request_dispatch_offers VALUES ($1, 'pending')`,
        [request.id],
      );
      await service.deactivateTripRequest(request.id, admin.id);
      expect(
        await db.query(
          `SELECT status FROM trip_request_dispatch_offers WHERE "requestId"=$1`,
          [request.id],
        ),
      ).toEqual([{ status: 'cancelled' }]);
      expect((await offers.findOneByOrFail({ id: offer.id })).status).toBe(
        DriverOfferStatus.CANCELLED,
      );
      await offers.update(offer.id, { status: DriverOfferStatus.ACCEPTED });
      await expect(
        service.deleteTripRequest(request.id, admin.id),
      ).rejects.toMatchObject({ status: 409 });
      await offers.update(offer.id, { status: DriverOfferStatus.CANCELLED });
      const outcomes = await Promise.allSettled(
        [1, 2].map(() => service.deleteTripRequest(request.id, admin.id)),
      );
      expect(outcomes.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(await requests.findOneBy({ id: request.id })).toBeNull();
      expect(
        await requests.count({ where: { id: request.id }, withDeleted: true }),
      ).toBe(1);
      expect(await offers.countBy({ tripRequestId: request.id })).toBe(1);
    });
  },
);
