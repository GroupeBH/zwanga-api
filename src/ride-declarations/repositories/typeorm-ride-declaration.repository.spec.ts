import { DataSource } from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { Booking } from '../../bookings/entities/booking.entity';
import { Trip } from '../../trips/entities/trip.entity';
import { User } from '../../users/entities/user.entity';
import { KycStatus } from '../../users/entities/kyc-document.entity';
import { TypeOrmRideDeclarationRepository } from './typeorm-ride-declaration.repository';

function fixture() {
  const order: string[] = [];
  const booking = {
    id: 'booking',
    passengerId: 'passenger',
    tripId: 'trip',
    rideEffectsPending: ['pickup'],
  } as Booking;
  const trip = { id: 'trip' } as Trip;
  const builder = {
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    setLock: jest.fn().mockReturnThis(),
    getOne: jest.fn(async () => {
      order.push('booking');
      return booking;
    }),
  };
  const users = {
    findOne: jest
      .fn()
      .mockResolvedValue({ kycDocuments: [{ status: KycStatus.APPROVED }] }),
  };
  const manager = {
    findOne: jest.fn(async () => {
      order.push('trip');
      return trip;
    }),
    getRepository: jest.fn((entity) =>
      entity === User ? users : { createQueryBuilder: () => builder },
    ),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    query: jest.fn().mockResolvedValue([]),
  };
  const outside = { findOne: jest.fn().mockResolvedValue(booking) };
  const db = {
    getRepository: jest.fn(() => outside),
    transaction: jest.fn((work) => work(manager)),
  };
  return {
    order,
    booking,
    trip,
    builder,
    users,
    manager,
    outside,
    db,
    repository: new TypeOrmRideDeclarationRepository(
      db as unknown as DataSource,
    ),
  };
}

describe('ride declaration transaction adapter', () => {
  it('reads only the lock/observation identity before the transaction', async () => {
    const h = fixture();
    await h.repository.findIdentity('booking');
    expect(h.outside.findOne).toHaveBeenCalledWith({
      where: { id: 'booking' },
      select: { id: true, tripId: true, passengerId: true },
    });
    expect(h.db.transaction).not.toHaveBeenCalled();
  });
  it('locks trip then booking, selects hidden receipts and uses the same manager for KYC and writes', async () => {
    const h = fixture();
    await h.repository.withLockedBooking('booking', 'trip', async (tx) => {
      expect(h.order).toEqual(['trip', 'booking']);
      expect(tx.booking).toBe(h.booking);
      expect(tx.trip).toBe(h.trip);
      expect(await tx.hasApprovedPassengerKyc()).toBe(true);
      await tx.persist({ rideDeclarations: {} }, 'dropoff');
    });
    expect(h.manager.findOne).toHaveBeenCalledWith(Trip, {
      where: { id: 'trip' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(h.builder.where).toHaveBeenCalledWith(
      'b.id = :bookingId AND b.tripId = :tripId',
      { bookingId: 'booking', tripId: 'trip' },
    );
    expect(h.builder.addSelect).toHaveBeenCalledWith([
      'b.rideDeclarations',
      'b.rideEffectsPending',
    ]);
    expect(h.builder.setLock).toHaveBeenCalledWith('pessimistic_write');
    expect(h.users.findOne).toHaveBeenCalledWith({
      where: { id: 'passenger' },
      relations: ['kycDocuments'],
    });
    expect(h.db.getRepository).not.toHaveBeenCalled();
    const [entity, id, patch] = h.manager.update.mock.calls[0];
    expect([entity, id]).toEqual([Booking, 'booking']);
    expect(patch.rideEffectsPending).toEqual(['pickup', 'dropoff']);
    expect(patch.rideEffectsVersion()).toBe('"rideEffectsVersion" + 1');
    expect(patch.rideEffectsRetryAt()).toBe(
      'GREATEST(COALESCE("rideEffectsRetryAt", CURRENT_TIMESTAMP), CURRENT_TIMESTAMP)',
    );
  });
  it('deduplicates follow-up stages without resetting the worker lease', async () => {
    const h = fixture();
    await h.repository.withLockedBooking('booking', 'trip', (tx) =>
      tx.persist({ rideDeclarations: {} }, 'pickup'),
    );
    expect(h.manager.update.mock.calls[0][2].rideEffectsPending).toEqual([
      'pickup',
    ]);
  });
  it.each([
    null,
    { kycDocuments: [] },
    { kycDocuments: [{ status: KycStatus.REJECTED }] },
  ])(
    'does not grant KYC from missing/unapproved evidence: %j',
    async (passenger) => {
      const h = fixture();
      h.users.findOne.mockResolvedValue(passenger);
      await h.repository.withLockedBooking('booking', 'trip', async (tx) => {
        expect(await tx.hasApprovedPassengerKyc()).toBe(false);
      });
      expect(h.manager.update).not.toHaveBeenCalled();
    },
  );
  it('keeps prompt acceptance on the same transaction and propagates failure for rollback', async () => {
    const h = fixture(),
      error = new Error('synthetic write failure');
    const prompt = {
      id: 'prompt',
      proposedAt: 'before',
      expiresAt: 'after',
      acceptedAt: 'now',
    };
    h.manager.query.mockRejectedValueOnce(error);
    await expect(
      h.repository.withLockedBooking('booking', 'trip', (tx) =>
        tx.persist(
          { rideDeclarations: {}, droppedOff: true },
          'dropoff',
          prompt,
        ),
      ),
    ).rejects.toBe(error);
    expect(h.manager.query).toHaveBeenCalledWith(
      'UPDATE bookings SET "arrivalPrompt"=$2::jsonb WHERE id=$1',
      ['booking', JSON.stringify(prompt)],
    );
    expect(h.db.transaction).toHaveBeenCalledTimes(1);
  });
  it.each(['trip', 'booking'])(
    'does not run domain work when the locked %s is missing',
    async (missing) => {
      const h = fixture(),
        work = jest.fn();
      if (missing === 'trip')
        h.manager.findOne.mockResolvedValueOnce(null as any);
      else h.builder.getOne.mockResolvedValueOnce(null as any);
      await expect(
        h.repository.withLockedBooking('booking', 'trip', work),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(work).not.toHaveBeenCalled();
    },
  );
});
