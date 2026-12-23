import { createHash } from 'node:crypto';
import { RideRescueOffers1780000178000 } from '../database/migrations/1780000178000-RideRescueOffers';
import { TripRequest, TripRequestStatus } from '../trip-requests/entities/trip-request.entity';
import { RideRescuesController } from '../trip-requests/ride-rescues.controller';
import { TripRequestsService } from '../trip-requests/trip-requests.service';
import { BookingsService } from '../bookings/bookings.service';
import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { GuestRideAccess1780000177000 } from '../database/migrations/1780000177000-GuestRideAccess';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { RescueSupport1780000179000 } from '../database/migrations/1780000179000-RescueSupport';
import { AdminWebPush1780000163000 } from '../database/migrations/1780000163000-AdminWebPush';
import { AdminWebPushService } from '../notifications/admin-web-push.service';
import { RescueSupport } from '../support/rescue-support';
import { rescueSupportPushAllowed } from '../support/rescue-support-notifications';
import { SupportService } from '../support/support.service';
import { SupportTicket } from '../support/entities/support-ticket.entity';
import { SupportTicketMessage } from '../support/entities/support-ticket-message.entity';
import * as webPush from 'web-push';

jest.mock('web-push', () => ({ sendNotification: jest.fn().mockResolvedValue({}) }));
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { Trip, TripStatus } from '../trips/entities/trip.entity';
import { DriverInterruptionWorkflow } from '../trips/driver-interruption.workflow';
import { TripInterruptionReason, DriverTripInterruptionRequest, DriverTripInterruptionConfirmation } from '../trips/entities/trip-interruption.entity';
import { guestRecord } from '../trip-requests/guest-passenger';
import { GuestAccess, guestSessionTracker } from './guest-access';
import { GuestRides } from './guest-rides.service';
import { GuestDelivery } from './guest-delivery';
import { GuestController } from './guest-rides.module';
import { randomUUID } from 'node:crypto';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)('guest ride on disposable PostgreSQL', () => {
  jest.setTimeout(180000);
  const cluster = new IsolatedPostgres(bin!);
  let db: DataSource;
  beforeAll(async () => {
    db = await cluster.start();
    db.setOptions({ entities: typeOrmEntities });
    await (db as any).buildMetadatas();
    await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
    await db.synchronize();
    await db.query('CREATE OR REPLACE FUNCTION public.zwanga_canonical_phone(text) RETURNS text LANGUAGE SQL IMMUTABLE AS $$ SELECT $1 $$');
    const runner = db.createQueryRunner();
    try {
      for (const migration of [new GuestRideAccess1780000177000(), new RideRescueOffers1780000178000(), new RescueSupport1780000179000()]) {
        await db.transaction(manager => migration.up(manager.queryRunner!));
      }
      await new AdminWebPush1780000163000().up(runner);
      await runner.query('CREATE TABLE IF NOT EXISTS partner_field_requests (id uuid PRIMARY KEY,status text)');
      await runner.query('CREATE TABLE trip_request_driver_refusals ("driverId" uuid, "requestId" uuid, reason varchar(40), PRIMARY KEY ("driverId","requestId"))');
    } finally { await runner.release(); }
  });
  afterAll(() => cluster.stop());

  it('only after pickup, two independent deliveries, OTP replay, scoped actions, account transfer and history', async () => {
    const phone = '+243810000001';
    const [driver, owner, member, outsider] = await db.getRepository(User).save(
      ['Driver', 'Owner', 'Guest', 'Other'].map(firstName => ({
        firstName, lastName: 'Synthetic', phone: firstName === 'Guest' ? phone : undefined, isPhoneVerified: false,
      })));
    const trip = await db.getRepository(Trip).save({
      driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B', departureDate: new Date(),
      totalSeats: 2, availableSeats: 1, pricePerSeat: 0, status: TripStatus.ACTIVE, startedAt: new Date(),
    });
    const contact = guestRecord({ phone, name: 'Test Guest', consent: true })!;
    const b = await db.getRepository(Booking).save({
      tripId: trip.id, passengerId: owner.id, status: BookingStatus.ACCEPTED, numberOfSeats: 1,
      isGuestRide: true, guestPassenger: contact, paymentAmount: 0,
    });
    let wa = false;
    const messaging = { sendGuestMessage: jest.fn(async (channel: string, _to: string, _message: string) => channel === 'sms' || wa) };
    const delivery = new GuestDelivery(db.manager, { get: (name: string) => name === 'GUEST_RIDES_ENABLED' ? 'true' : null } as any, messaging as any);
    const access = new GuestAccess(db.manager, delivery, messaging as any);
    const bookings = { requestPassengerTripInterruption: jest.fn() };
    const workflow = new DriverInterruptionWorkflow(db.manager, bookings as any);
    const rides = new GuestRides(db.manager, delivery, {
      confirmDriverTripInterruption: (tripId: string, passengerId: string, dto: { bookingId: string }, id: string) =>
        workflow.respond(tripId, passengerId, dto.bookingId, true, undefined, id, true),
      decideDriverInterruption: workflow.decide.bind(workflow),
    } as any);
    const linkedRequest = await db.getRepository(TripRequest).save({
      passengerId: owner.id, selectedDriverId: driver.id, tripId: trip.id, status: TripRequestStatus.DRIVER_SELECTED,
      numberOfSeats: 1, isGuestRide: true, guestPassenger: contact,
      departureLocation: 'A', arrivalLocation: 'B', departureDateMin: new Date(), departureDateMax: new Date(),
    });
    const disabled = new GuestDelivery(db.manager, { get: () => 'false' } as any, messaging as any);
    expect(new GuestController(access, rides, delivery).capabilities()).toEqual({ canCreate: true });
    expect(new GuestController(access, rides, disabled).capabilities()).toEqual({ canCreate: false });
    const invalidOrigin = new GuestDelivery(db.manager, {
      get: (name: string) => name === 'GUEST_RIDES_ENABLED' ? 'true' : 'http://example.test',
    } as any, messaging as any);
    expect(new GuestController(access, rides, invalidOrigin).capabilities()).toEqual({ canCreate: false });
    await db.query(`UPDATE trip_requests SET "updatedAt"=now()-interval '31 days' WHERE id=$1`, [linkedRequest.id]);
    await db.query(`UPDATE bookings SET "updatedAt"=now()-interval '31 days' WHERE id=$1`, [b.id]);
    const readContact = async () => (await db.query(
      'SELECT "guestPassenger" FROM trip_requests WHERE id=$1', [linkedRequest.id],
    ))[0].guestPassenger;
    await disabled.expire();
    expect(await readContact()).toEqual(contact);
    expect((await db.query('SELECT "guestPassenger" FROM bookings WHERE id=$1', [b.id]))[0].guestPassenger)
      .toEqual(contact);
    await delivery.dispatch();
    expect(messaging.sendGuestMessage).not.toHaveBeenCalled();
    await db.getRepository(Booking).update(b.id, { pickedUp: true, pickedUpAt: new Date() });
    await Promise.all([delivery.dispatch(), delivery.dispatch()]);
    expect(messaging.sendGuestMessage.mock.calls.map(c => c[0])).toEqual(['sms', 'whatsapp']);
    expect(messaging.sendGuestMessage.mock.calls[0][2]).toContain('Suivez votre trajet');
    const invitation = messaging.sendGuestMessage.mock.calls[0][2].split('#')[1];
    expect(invitation).not.toBe(contact.guestId);
    expect(messaging.sendGuestMessage.mock.calls[1][2]).toContain(invitation);
    wa = true;
    await db.query('UPDATE guest_ride_access SET "retryAt"=now()');
    await delivery.dispatch();
    expect(messaging.sendGuestMessage.mock.calls[2][0]).toBe('whatsapp');
    expect(messaging.sendGuestMessage).toHaveBeenCalledTimes(3);
    await access.sendCode(invitation);
    await expect(access.sendCode(invitation)).rejects.toThrow();
    const code = messaging.sendGuestMessage.mock.calls[3][2].match(/\d{6}/)![0];
    await expect(access.verify(invitation, '000000')).rejects.toThrow();
    const { session } = await access.verify(invitation, code);
    await expect(access.verify(invitation, code)).rejects.toThrow();
    const tracker = (token: string) => guestSessionTracker({ ip: 'relay', body: { session: token } });
    expect(tracker('0'.repeat(64))).toBe('ip:relay');
    expect(tracker(session)).toMatch(/^guest:/);
    expect(tracker(session)).not.toContain(session);
    expect(await access.fromSession(session)).toBe(b.id);
    await expect(access.fromSession(invitation)).rejects.toThrow();
    await db.getRepository(Trip).update(trip.id, {
      currentLocation: { type: 'Point', coordinates: [15.32, -4.31] }, lastLocationUpdateAt: new Date(),
    });
    await db.getRepository(Trip).update(trip.id, {
      arrivalPoint: { type: 'Point', coordinates: [15.40, -4.31] },
      arrivalReference: 'Final', estimatedArrivalDate: new Date(Date.now() + 3600000),
    });
    await db.getRepository(Booking).update(b.id, {
      passengerDestinationPoint: { type: 'Point', coordinates: [15.40, -4.31] },
    });
    const view = await rides.read(b.id);
    expect(view.estimatedArrivalDate).toBeTruthy();
    expect(view.destinationReference).toBe('Final');
    await db.getRepository(Booking).update(b.id, {
      passengerDestination: 'C', passengerDestinationPoint: { type: 'Point', coordinates: [15.35, -4.31] },
    });
    expect(await rides.read(b.id)).toMatchObject({ destination: 'C', estimatedArrivalDate: null, destinationReference: null });
    expect(view).toMatchObject({ origin: 'A', destination: 'B', seats: 1, driver: 'Driver S.',
      payment: { amount: 0 }, location: { latitude: -4.31, longitude: 15.32 } });
    expect(JSON.stringify(view)).not.toContain(driver.id);
    await db.getRepository(Trip).update(trip.id, { lastLocationUpdateAt: new Date(Date.now() - 150000) });
    expect((await rides.read(b.id)).location).toBeNull();
    expect(view.phase).toBe('ongoing');
    expect(JSON.stringify(view)).not.toContain(owner.id);
    expect(JSON.stringify(view)).not.toContain(phone);
    for (const action of ['emergency', 'withdraw']) {
      await expect(rides.act(b.id, { action, requestId: randomUUID() } as any)).rejects.toMatchObject({ status: 403 });
    }
    expect(bookings.requestPassengerTripInterruption).not.toHaveBeenCalled();
    expect(await rides.sync(member.id)).toEqual([]);
    await db.getRepository(User).update(member.id, { isPhoneVerified: true });
    const lists = await Promise.all([rides.sync(member.id), rides.sync(member.id)]);
    expect(lists[0][0].bookingId).toBe(b.id);
    await expect(rides.read(b.id, outsider.id)).rejects.toThrow();
    expect((await rides.read(b.id, member.id)).linked).toBe(true);
    expect(await db.query('SELECT id FROM notifications WHERE "eventKey"=$1', ['guest-linked:' + b.id])).toHaveLength(1);
    const request = await db.getRepository(DriverTripInterruptionRequest).save({
      tripId: trip.id, requestedByDriverId: driver.id, requiredPassengerCount: 1, requestedAt: new Date(),
      reason: TripInterruptionReason.EMERGENCY,
    });
    await db.getRepository(DriverTripInterruptionConfirmation).save({
      requestId: request.id, bookingId: b.id, passengerId: owner.id, tripId: trip.id,
    });
    expect((await rides.read(b.id)).pause?.id).toBe(request.id);
    await expect(workflow.respond(trip.id, owner.id, b.id, true)).rejects.toThrow();
    await expect(workflow.respond(trip.id, owner.id, b.id, true, undefined, randomUUID())).rejects.toThrow();
    await expect(workflow.respond(trip.id, owner.id, b.id, true, undefined, request.id)).rejects.toThrow();
    await expect(rides.act(b.id, { action: 'confirm', requestId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    await expect(rides.act(b.id, { action: 'confirm', requestId: request.id }, member.id)).resolves.toMatchObject({ phase: 'paused' });
    const dto = { requestId: request.id, bookingId: b.id, decision: 'wait' as const };
    await expect(workflow.decide(trip.id, owner.id, dto)).rejects.toThrow();
    await rides.act(b.id, { action: 'wait', requestId: request.id });
    expect((await rides.read(b.id)).pause?.decision).toBe('wait');
    await db.getRepository(Trip).update(trip.id, { lastLocationUpdateAt: new Date() });
    await db.getRepository(Booking).update(b.id, { droppedOff: true, status: BookingStatus.COMPLETED });
    expect((await rides.read(b.id)).location).toBeNull();
    expect((await rides.sync(member.id))[0].active).toBe(false);
    await db.query('UPDATE guest_ride_sessions SET expires=now() WHERE "bookingId"=$1', [b.id]);
    await expect(access.fromSession(session)).rejects.toThrow();
    expect(tracker(session)).toBe('ip:relay');
    await expect(rides.act(b.id, { action: 'wait', requestId: request.id }, member.id)).rejects.toThrow();
    expect((await db.getRepository(Booking).findOneByOrFail({ id: b.id })).passengerId).toBe(owner.id);
    await disabled.expire();
    expect(await readContact()).toEqual(contact);
    await db.query('UPDATE bookings SET "updatedAt"=now()-interval \'31 days\' WHERE id=$1', [b.id]);
    await db.query('UPDATE guest_ride_access SET "issuedAt"=now()-interval \'31 days\' WHERE "bookingId"=$1', [b.id]);
    await disabled.expire();
    await disabled.expire();
    const [redacted] = await db.query(`SELECT b."guestPassenger",a.phone FROM bookings b
      JOIN guest_ride_access a ON a."bookingId"=b.id WHERE b.id=$1`, [b.id]);
    expect(redacted).toEqual({ phone: null, guestPassenger: { guestId: contact.guestId, consentedAt: contact.consentedAt } });
    expect(await readContact()).toEqual(redacted.guestPassenger);
  });
  it.each([true, false])('ordinary pause belongs only to organizer (accepted=%s)', async accepted => {
    const [driver, owner] = await db.getRepository(User).save(['Driver','Owner'].map(firstName => ({
      firstName, lastName: 'Synthetic',
    })));
    const trip = await db.getRepository(Trip).save({
      driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B', departureDate: new Date(),
      totalSeats: 2, availableSeats: 1, pricePerSeat: 0, status: TripStatus.ACTIVE, startedAt: new Date(),
    });
    const b = await db.getRepository(Booking).save({
      tripId: trip.id, passengerId: owner.id, status: BookingStatus.ACCEPTED, numberOfSeats: 1,
      pickedUp: true, pickedUpAt: new Date(), isGuestRide: true, paymentAmount: 0,
    });
    const request = await db.getRepository(DriverTripInterruptionRequest).save({
      tripId: trip.id, requestedByDriverId: driver.id, requiredPassengerCount: 1,
      reason: TripInterruptionReason.PERSONAL, requestedAt: new Date(),
    });
    await db.getRepository(DriverTripInterruptionConfirmation).save({
      requestId: request.id, bookingId: b.id, passengerId: owner.id, tripId: trip.id,
    });
    await db.query('INSERT INTO guest_ride_access ("bookingId","guestId","retryAt") VALUES ($1,$2,NULL)',
      [b.id, randomUUID()]);
    const rides = new GuestRides(db.manager, { enabled: true } as any, {} as any);
    expect((await rides.read(b.id)).pause).toMatchObject({ emergency: false, response: 'pending' });
    for (const action of ['confirm', 'reject', 'quote', 'stop', 'wait'] as const) {
      await expect(rides.act(b.id, { action, requestId: request.id })).rejects.toMatchObject({ status: 403 });
    }
    const workflow = new DriverInterruptionWorkflow(db.manager, {} as any);
    const respond = (id?: string, guest = false) => workflow.respond(trip.id, owner.id, b.id, accepted, undefined, id, guest);
    await expect(respond()).rejects.toThrow();
    await expect(respond(randomUUID())).rejects.toThrow();
    await expect(respond(request.id, true)).rejects.toThrow();
    expect((await respond(request.id)).paused).toBe(accepted);
    if (accepted) {
      const dto = { bookingId: b.id, requestId: request.id, decision: 'wait' as const };
      await expect(workflow.decide(trip.id, owner.id, dto, true)).rejects.toThrow();
      await workflow.decide(trip.id, owner.id, dto);
      const confirmation = await db.getRepository(DriverTripInterruptionConfirmation).findOneByOrFail({ requestId: request.id });
      expect(confirmation.decision).toBe('wait');
    }
  });

  it.each([false, true])('emergency rescue only by owner with separate price, one request (guest=%s)', async guest => {
    const [driver, owner] = await db.getRepository(User).save(['Driver','Owner'].map(firstName => ({
      firstName, lastName: 'Synthetic',
    })));
    const point = (x: number) => ({ type: 'Point' as const, coordinates: [x, -4.31] });
    const trip = await db.getRepository(Trip).save({
      driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B', departureDate: new Date(),
      departurePoint: point(15.3), arrivalPoint: point(15.42), currentLocation: point(15.33), lastLocationUpdateAt: new Date(),
      totalSeats: 2, availableSeats: 1, pricePerSeat: 10000, status: TripStatus.ACTIVE, startedAt: new Date(),
    });
    const b = await db.getRepository(Booking).save({
      tripId: trip.id, passengerId: owner.id, status: BookingStatus.ACCEPTED, numberOfSeats: 1,
      passengerDestination: 'C', passengerDestinationPoint: point(15.40),
      pickedUp: true, pickedUpAt: new Date(), isGuestRide: guest, paymentAmount: 10000, grossPaymentAmount: 10000,
    });
    if (guest) {
      await db.getRepository(TripRequest).save({
        passengerId: owner.id, selectedDriverId: driver.id, tripId: trip.id, status: TripRequestStatus.DRIVER_SELECTED,
        numberOfSeats: 1, isGuestRide: true, guestPassenger: guestRecord({ phone: '+243810000002', name: 'Test Two', consent: true }),
        departureLocation: 'A', arrivalLocation: 'C', departureDateMin: new Date(), departureDateMax: new Date(),
      });
      const msg = { sendGuestMessage: jest.fn(async () => true) };
      await new GuestDelivery(db.manager, { get: (name: string) => name === 'GUEST_RIDES_ENABLED' ? 'true' : null } as any, msg as any).dispatch();
      expect(msg.sendGuestMessage).toHaveBeenCalledTimes(2);
    }
    const request = await db.getRepository(DriverTripInterruptionRequest).save({
      tripId: trip.id, requestedByDriverId: driver.id, requiredPassengerCount: 1,
      reason: TripInterruptionReason.EMERGENCY, requestedAt: new Date(),
    });
    await db.getRepository(DriverTripInterruptionConfirmation).save({
      requestId: request.id, bookingId: b.id, passengerId: owner.id, tripId: trip.id,
    });
    const service: BookingsService = Object.assign(Object.create(BookingsService.prototype), {
      bookingRepository: db.getRepository(Booking), calculateRouteDistanceMeters: jest.fn(async (_start, end) =>
        end.coordinates[0] === 15.4 ? 10000 : 3000), settleDriverInterruptionFare: jest.fn(),
    });
    const workflow = new DriverInterruptionWorkflow(db.manager, service);
    await workflow.respond(trip.id, owner.id, b.id, true, undefined, guest ? request.id : undefined, guest);
    const dto = { bookingId: b.id, requestId: request.id };
    const quote = await workflow.quote(trip.id, owner.id, dto);
    const user = { user: { userId: owner.id } };
    const dispatch = jest.fn();
    const requests = Object.assign(Object.create(TripRequestsService.prototype), {
      guestConfig: { get: (name: string) => name === 'GUEST_RIDES_ENABLED' ? 'true' : undefined },
      MAX_SEATS_WITHOUT_APPROVED_KYC: 2, logger: { log: jest.fn(), warn: jest.fn(), debug: jest.fn() }, userRepository: db.getRepository(User),
      tripRequestRepository: db.getRepository(TripRequest), driverDispatch: { enabled: true, notifyScheduledRequest: dispatch },
      recommendPrice: jest.fn(async () => ({ recommendedPricePerSeat: 4200 })),
      findOne: (id: string) => db.getRepository(TripRequest).findOneByOrFail({ id }),
    });
    const rescues = new RideRescuesController(db.manager, requests);
    expect(await rescues.list(user)).toEqual([]);
    if (guest) {
      const rides = new GuestRides(db.manager, { enabled: true } as any, {
        getDriverInterruptionFare: workflow.quote.bind(workflow),
        decideDriverInterruption: workflow.decide.bind(workflow),
      } as any);
      await rides.act(b.id, { action: 'wait', requestId: request.id });
      expect(await rescues.list(user)).toEqual([]);
      const preview = await rides.act(b.id, { action: 'quote', requestId: request.id });
      expect(preview).toMatchObject({ quoteId: quote.id, amount: 3000 });
      await rides.act(b.id, { action: 'stop', requestId: request.id, quoteId: quote.id });
    } else {
      await workflow.decide(trip.id, owner.id, { ...dto, decision: 'stop', quoteId: quote.id });
    }
    expect(await rescues.list(user)).toMatchObject([{ bookingId: b.id, guest, destination: 'C' }]);
    await expect(rescues.quote({ user: { userId: driver.id } }, b.id)).rejects.toThrow();
    const expired = await rescues.quote(user, b.id);
    await db.query('UPDATE ride_rescue_offers SET "expiresAt"=now() WHERE "bookingId"=$1', [b.id]);
    await expect(rescues.accept(user, b.id, { quoteId: expired.quoteId! })).rejects.toThrow();
    const offer = await rescues.quote(user, b.id);
    expect(offer.quoteId).not.toBe(expired.quoteId);
    expect(offer).toMatchObject({ previous: 3000, total: 4200 });
    await expect(rescues.accept(user, b.id, { quoteId: randomUUID() })).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
    const accepted = await Promise.all([0,1].map(() => rescues.accept(user, b.id, { quoteId: offer.quoteId! })));
    expect(accepted[0].requestId).toBe(accepted[1].requestId);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const replacement = await db.getRepository(TripRequest).findOneByOrFail({ id: accepted[0].requestId });
    expect(replacement).toMatchObject({ passengerId: owner.id, isGuestRide: guest, immediateDispatch: true,
      departurePoint: point(15.33), arrivalPoint: point(15.4) });
    expect(await db.query('SELECT reason FROM trip_request_driver_refusals WHERE "driverId"=$1 AND "requestId"=$2',
      [driver.id, replacement.id])).toEqual([{ reason: 'emergency_replacement' }]);
    expect(await rescues.list(user)).toEqual([]);
    // The timer starts only on confirmation of a new request. An accepted quote
    // remains an active search even though the five-minute quote later expires.
    const [clock] = await db.query(`SELECT "supportDueAt" BETWEEN now()+interval '2 minutes' AND now()+interval '3 minutes'
      AS scheduled FROM ride_rescue_offers WHERE "bookingId"=$1`, [b.id]);
    expect(clock.scheduled).toBe(true);
    const support = new SupportService(db.getRepository(SupportTicket), db.getRepository(SupportTicketMessage),
      db.getRepository(User), {} as any, {} as any, {} as any);
    const job = new RescueSupport(db.manager, support);
    const ticketForOwner = async () => (await support.listUserTickets(owner.id, {})).data;
    await job.dispatch();
    expect(await ticketForOwner()).toHaveLength(0);
    const due = () => db.query(`UPDATE ride_rescue_offers SET "supportDueAt"=now()-interval '1 second' WHERE "bookingId"=$1`, [b.id]);
    const requestsRepo = db.getRepository(TripRequest);
    for (const status of [TripRequestStatus.CANCELLED, TripRequestStatus.EXPIRED, TripRequestStatus.DRIVER_SELECTED]) {
      await requestsRepo.update(replacement.id, { status });
      await due();
      await job.dispatch();
      expect(await ticketForOwner()).toHaveLength(0);
    }
    await requestsRepo.update(replacement.id, { status: TripRequestStatus.PENDING, departureDateMax: new Date(Date.now()-60000) });
    await due();
    await job.dispatch();
    expect(await ticketForOwner()).toHaveLength(0);
    await requestsRepo.update(replacement.id, { status: guest ? TripRequestStatus.OFFERS_RECEIVED : TripRequestStatus.PENDING,
      departureDateMax: replacement.departureDateMax });
    const [admin, suspended] = await db.getRepository(User).save([UserStatus.ACTIVE, UserStatus.SUSPENDED].map(status => ({
      firstName: 'Support', lastName: 'Synthetic', role: UserRole.ADMIN, status,
    })));
    await db.query(`INSERT INTO admin_web_push_subscriptions ("userId",endpoint,p256dh,auth)
      VALUES ($1,$2,'test','test')`, [admin.id, 'https://fcm.googleapis.com/fcm/send/' + admin.id]);
    await due();
    const failing = jest.spyOn(support, 'createTicketInTransaction').mockImplementationOnce(async (m, u, dto) => {
      await SupportService.prototype.createTicketInTransaction.call(support, m, u, dto);
      throw new Error('transaction rollback');
    });
    await job.dispatch();
    expect(failing).toHaveBeenCalledTimes(1);
    failing.mockRestore();
    expect(await ticketForOwner()).toHaveLength(0);
    await Promise.all([job.dispatch(), job.dispatch()]);
    await job.dispatch();
    const tickets = await ticketForOwner();
    expect(tickets).toHaveLength(1);
    const ticket = tickets[0];
    expect(ticket).toMatchObject({ status: 'open', priority: 'urgent', category: 'safety', userId: owner.id });
    expect(ticket.subject.includes('invité')).toBe(guest);
    const detail = await support.getUserTicket(owner.id, ticket.id);
    expect(detail.messages).toHaveLength(1);
    expect(detail.messages[0].content).toContain(replacement.id);
    expect(detail.messages[0].content).not.toContain('Test Two');
    const alerts = await db.query(`SELECT "userId",data FROM notifications WHERE data->>'ticketId'=$1`, [ticket.id]);
    const notice = alerts.find(n => n.userId===admin.id);
    expect(notice.data).toMatchObject({ type: 'rescue_support_alert', requestId: replacement.id });
    expect(alerts.filter(n => n.userId===admin.id)).toHaveLength(1);
    expect(alerts.find(n => n.userId===suspended.id || n.userId===driver.id)).toBeUndefined();
    expect(alerts.filter(n => n.userId===owner.id)).toEqual([{ userId: owner.id,
      data: { type: 'ride_rescue_support_opened', ticketId: ticket.id } }]);
    expect(await rescueSupportPushAllowed(db.manager, notice)).toBe(true);
    expect(await rescueSupportPushAllowed(db.manager, { ...notice, userId: suspended.id })).toBe(false);
    const push = new AdminWebPushService(db, { get: () => 'test', getOrThrow: () => 'test' } as any);
    const sender = jest.mocked(webPush.sendNotification);
    sender.mockClear();
    if (guest) await requestsRepo.update(replacement.id, { status: TripRequestStatus.CANCELLED });
    await push.dispatch();
    await push.dispatch();
    expect(sender).toHaveBeenCalledTimes(guest ? 0 : 1);
    if (!guest) {
      expect(JSON.parse(String(sender.mock.calls[0][1]))).toMatchObject({ type: 'rescue_support_alert', ticketId: ticket.id });
      await db.getRepository(SupportTicket).update(ticket.id, { assignedAdminId: admin.id });
    }
    expect(await rescueSupportPushAllowed(db.manager, notice)).toBe(false);
  });

  it.each([false, true])('limits local guest SMS to one attempt after pickup, linked request and provider acceptance = %s', async linked => {
    const phone = '+243810000009';
    const settings = {
      GUEST_RIDES_ENABLED: 'local-sms', NODE_ENV: 'development', DATABASE_HOST: 'localhost',
      GUEST_RIDES_TEST_PHONE_SHA256: createHash('sha256').update(phone).digest('hex'),
      GUEST_RIDES_TEST_SINCE: new Date().toISOString(), GUEST_RIDES_TEST_WEB_URL: 'http://127.0.0.1:3100',
    };
    const messaging = { sendGuestMessage: jest.fn(async (_channel: string, _to: string, _body: string) => linked) };
    const delivery = new GuestDelivery(db.manager, { get: (name: string) => settings[name] } as any, messaging as any);
    const [driver, owner, other] = await db.getRepository(User).save(
      ['LocalDriver', 'LocalOwner', 'LocalOther'].map(firstName => ({ firstName, lastName: 'Synthetic' })));
    const trip = await db.getRepository(Trip).save({
      driverId: driver.id, departureLocation: 'A', arrivalLocation: 'B', departureDate: new Date(),
      totalSeats: 2, availableSeats: 0, pricePerSeat: 0, status: TripStatus.ACTIVE, startedAt: new Date(),
    });
    const create = (passengerId: string, number: string) => db.getRepository(Booking).save({
      tripId: trip.id, passengerId, status: BookingStatus.ACCEPTED, numberOfSeats: 1, paymentAmount: 0,
      isGuestRide: true, guestPassenger: guestRecord({ phone: number, name: 'Test Guest', consent: true })!,
    });
    const wrong = await create(other.id, '+243810000008');
    const chosen = await create(owner.id, phone);
    if (linked) {
      await db.getRepository(TripRequest).save({
        passengerId: owner.id, selectedDriverId: driver.id, tripId: trip.id, status: TripRequestStatus.DRIVER_SELECTED,
        isGuestRide: true, guestPassenger: chosen.guestPassenger, numberOfSeats: 1,
        departureLocation: 'A', arrivalLocation: 'B', departureDateMin: new Date(), departureDateMax: new Date(),
      });
      await db.query('UPDATE bookings SET "guestPassenger"=NULL WHERE id=$1', [chosen.id]);
    }
    const board = (id: string) => db.getRepository(Booking).update(id, { pickedUp: true, pickedUpAt: new Date() });
    await board(wrong.id);
    await delivery.dispatch();
    expect(messaging.sendGuestMessage).not.toHaveBeenCalled();
    await board(chosen.id);
    await Promise.all([delivery.dispatch(), delivery.dispatch()]);
    await delivery.dispatch();
    expect(messaging.sendGuestMessage).toHaveBeenCalledTimes(1);
    expect(messaging.sendGuestMessage).toHaveBeenCalledWith('sms', phone, expect.stringContaining(settings.GUEST_RIDES_TEST_WEB_URL + '/invite#'));
    const [saved] = await db.query('SELECT * FROM guest_ride_access WHERE "bookingId"=$1', [chosen.id]);
    expect(saved).toMatchObject({ attempts: 1, retryAt: null, smsSent: linked, whatsappSent: false });
    settings.GUEST_RIDES_TEST_PHONE_SHA256 = createHash('sha256').update('+243810000008').digest('hex');
    await delivery.dispatch();
    const access = new GuestAccess(db.manager, delivery, messaging as any);
    await expect(access.sendCode(saved.invitation)).rejects.toMatchObject({ status: 403 });
    expect(messaging.sendGuestMessage).toHaveBeenCalledTimes(1);
  });
});
