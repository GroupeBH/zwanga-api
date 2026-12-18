import { ConflictException, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { BookingsService } from './bookings.service';
import { BookingStatus } from './entities/booking.entity';
import { TripStatus } from '../trips/entities/trip.entity';
import { PassengerTripInterruptionRequest, TripInterruptionStatus } from '../trips/entities/trip-interruption.entity';
import { CancelPassengerTripInterruptionDto } from '../trips/dto/trip-interruption.dto';
import { BookingsController } from './bookings.controller';

function fixture() {
  const service: any = Object.create(BookingsService.prototype);
  const booking: any = { id: 'booking', passengerId: 'passenger', tripId: 'trip', status: BookingStatus.ACCEPTED,
    pickedUp: true, paymentAmount: 8000, trip: { id: 'trip', driverId: 'driver', status: TripStatus.ACTIVE } };
  const request: any = { id: 'stop', bookingId: 'booking', status: TripInterruptionStatus.PENDING };
  const query = { insert: jest.fn().mockReturnThis(), into: jest.fn().mockReturnThis(), values: jest.fn().mockReturnThis(),
    onConflict: jest.fn().mockReturnThis(), execute: jest.fn().mockResolvedValue({}) };
  const manager = { query: jest.fn().mockResolvedValue([]), update: jest.fn().mockResolvedValue({ affected: 1 }),
    createQueryBuilder: () => query };
  Object.assign(service, {
    bookingRepository: { findOne: jest.fn().mockResolvedValue(booking) },
    passengerTripInterruptionRepository: { findOne: jest.fn().mockResolvedValue(request) },
    dataSource: { transaction: jest.fn(async work => work(manager)) },
    rideAlertChanges: { enqueue: jest.fn() }, invalidateBookingCaches: jest.fn().mockResolvedValue(undefined),
    findOne: jest.fn().mockResolvedValue({ ...booking, interruptionRequest: null }),
  });
  return { service, booking, request, manager, query,
    cancel: () => service.cancelPassengerTripInterruption('booking', 'passenger', 'stop') };
}

describe('passenger early-stop withdrawal', () => {
  it('cancels only the exact pending request and atomically persists a unique driver notification before realtime refresh', async () => {
    const f = fixture(); const before = JSON.stringify(f.booking);
    await f.cancel();
    expect(f.service.bookingRepository.findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'booking', passengerId: 'passenger' } }));
    expect(f.service.passengerTripInterruptionRepository.findOne).toHaveBeenCalledWith({ where: { bookingId: 'booking', id: 'stop' } });
    expect(f.manager.update).toHaveBeenCalledWith(PassengerTripInterruptionRequest,
      { id: 'stop', bookingId: 'booking', status: 'pending' }, { status: 'cancelled', cancelledAt: expect.any(Date) });
    expect(f.query.values).toHaveBeenCalledWith(expect.objectContaining({ eventKey: 'passenger-interruption:stop:cancelled', userId: 'driver',
      data: { type: 'passenger_trip_interruption_cancelled', role: 'driver', bookingId: 'booking', tripId: 'trip', requestId: 'stop' } }));
    expect(f.query.onConflict).toHaveBeenCalledWith('("eventKey") DO NOTHING');
    expect(f.service.rideAlertChanges.enqueue).toHaveBeenCalledWith({ kind: 'booking', id: 'booking', terminal: false });
    expect(f.service.invalidateBookingCaches.mock.invocationCallOrder[0]).toBeLessThan(f.service.rideAlertChanges.enqueue.mock.invocationCallOrder[0]);
    expect(JSON.stringify(f.booking)).toBe(before);
  });

  it('refuses another passenger before looking up or changing any request', async () => {
    const f = fixture(); f.service.bookingRepository.findOne.mockResolvedValue(null);
    await expect(f.cancel()).rejects.toBeInstanceOf(NotFoundException);
    expect(f.service.passengerTripInterruptionRepository.findOne).not.toHaveBeenCalled();
    expect(f.manager.update).not.toHaveBeenCalled();
  });

  it('does not substitute a newer request when the expected id is missing', async () => {
    const f = fixture(); f.service.passengerTripInterruptionRepository.findOne.mockResolvedValue(null);
    await expect(f.cancel()).rejects.toBeInstanceOf(NotFoundException);
    expect(f.service.passengerTripInterruptionRepository.findOne).toHaveBeenCalledTimes(1);
    expect(f.manager.update).not.toHaveBeenCalled();
  });

  it.each(['confirmed', 'completed', 'rejected'])('cannot withdraw a %s request', async status => {
    const f = fixture(); f.request.status = status;
    await expect(f.cancel()).rejects.toBeInstanceOf(ConflictException);
    expect(f.manager.update).not.toHaveBeenCalled(); expect(f.query.execute).not.toHaveBeenCalled();
  });

  it.each(['droppedOff', 'droppedOffConfirmedByPassenger', 'bookingCompleted', 'tripCompleted'])('refuses after %s', async state => {
    const f = fixture();
    if (state === 'bookingCompleted') f.booking.status = BookingStatus.COMPLETED;
    else if (state === 'tripCompleted') f.booking.trip.status = TripStatus.COMPLETED;
    else f.booking[state] = true;
    await expect(f.cancel()).rejects.toBeInstanceOf(ConflictException); expect(f.manager.update).not.toHaveBeenCalled();
  });

  it('losing the conditional update race cannot enqueue a false cancellation or alter a fare', async () => {
    const f = fixture(); f.manager.update.mockResolvedValue({ affected: 0 });
    await expect(f.cancel()).rejects.toBeInstanceOf(ConflictException);
    expect(f.query.execute).not.toHaveBeenCalled(); expect(f.service.rideAlertChanges.enqueue).not.toHaveBeenCalled();
    expect(f.booking.paymentAmount).toBe(8000);
  });

  it('a repeated acknowledged cancellation reads current state without cancelling a replacement or duplicating notification', async () => {
    const f = fixture(); f.request.status = TripInterruptionStatus.CANCELLED;
    const newer = { ...f.booking, interruptionRequest: { ...f.request, id: 'replacement', status: 'pending' } };
    f.service.findOne.mockResolvedValue(newer);
    await expect(f.cancel()).resolves.toBe(newer);
    expect(f.service.dataSource.transaction).not.toHaveBeenCalled(); expect(f.query.execute).not.toHaveBeenCalled();
  });

  it('failed notification persistence aborts the transaction and sends no committed-state hint', async () => {
    const f = fixture(); f.query.execute.mockRejectedValue(new Error('outbox unavailable'));
    await expect(f.cancel()).rejects.toThrow('outbox unavailable');
    expect(f.service.invalidateBookingCaches).not.toHaveBeenCalled(); expect(f.service.rideAlertChanges.enqueue).not.toHaveBeenCalled();
    // Transaction rollback itself requires PostgreSQL validation; this test checks error propagation.
  });

  it('keeps the legacy no-id API working for pending requests', async () => {
    const f = fixture(); await f.service.cancelPassengerTripInterruption('booking', 'passenger');
    expect(f.service.passengerTripInterruptionRepository.findOne).toHaveBeenCalledWith({ where: { bookingId: 'booking', status: 'pending' } });
  });

  it('validates the optional exact-request id and passes it through the controller', async () => {
    const dto = new CancelPassengerTripInterruptionDto(); expect(await validate(dto)).toHaveLength(0);
    dto.requestId = 'not-an-id'; expect(await validate(dto)).toHaveLength(1);
    dto.requestId = 'ffb15b2c-c9dd-4e44-a6b7-f8d8885feac6'; expect(await validate(dto)).toHaveLength(0);
    const f = fixture(), controller: any = Object.create(BookingsController.prototype); controller.bookingsService = f.service;
    const method = jest.spyOn(f.service, 'cancelPassengerTripInterruption').mockResolvedValue(f.booking);
    await controller.cancelTripInterruption({ user: { userId: 'passenger' } }, 'booking', dto);
    expect(method).toHaveBeenCalledWith('booking', 'passenger', dto.requestId);
  });
});
