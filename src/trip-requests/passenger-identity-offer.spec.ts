import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CounterOfferDto } from './dto/counter-offer.dto';
import { assertOfferPassengerIdentity, passengerIdentityOfferNotice } from './passenger-identity-offer';
import { KycDocument, KycStatus } from '../users/entities/kyc-document.entity';
import { TripRequestsService } from './trip-requests.service';

describe('Passenger identity condition on a driver offer', () => {
  const base = { vehicleId: '11111111-1111-4111-8111-111111111111', pricePerSeat: 3000 };
  it('validates a real boolean and keeps only the supported offer fields', async () => {
    expect(await validate(plainToInstance(CounterOfferDto, { ...base, requiresPassengerKyc: true,
      departureDate: '2099-01-01T00:00:00Z', departureCoordinates: [15.31, -4.3] }),
      { whitelist: true, forbidNonWhitelisted: true })).toEqual([]);
    for (const extra of [{ requiresPassengerKyc: 'false' }, { passengerId: base.vehicleId }, { departureCoordinates: [15] }])
      expect((await validate(plainToInstance(CounterOfferDto, { ...base, ...extra }),
        { whitelist: true, forbidNonWhitelisted: true })).length).toBeGreaterThan(0);
  });
  it('persists the requirement and selected route through the existing conditional-offer use case', async () => {
    const createDriverOffer = jest.fn().mockResolvedValue({ id: 'offer' });
    const service = Object.assign(Object.create(TripRequestsService.prototype), {
      tripRequestRepository: { findOne: async () => ({ numberOfSeats: 2, departureDateMin: new Date('2099-01-01') }) }, createDriverOffer,
    });
    await service.proposeCounterOffer('driver', 'request', { ...base, requiresPassengerKyc: true,
      departureDate: '2099-01-02T00:00:00Z', departureCoordinates: [15.31, -4.3], arrivalReference: 'Repère test', negotiationVersion: 1 });
    expect(createDriverOffer).toHaveBeenCalledWith('driver', 'request', expect.objectContaining({
      requiresPassengerKyc: true, availableSeats: 2, proposedDepartureDate: '2099-01-02T00:00:00Z',
      departureCoordinates: [15.31, -4.3], arrivalReference: 'Repère test',
    }), true, 1);
  });
  it.each([true, false])('checks authoritative approval on the transaction without returning document data (%s)', async approved => {
    const exists = jest.fn().mockResolvedValue(approved);
    const getRepository = jest.fn().mockReturnValue({ exists });
    const result = assertOfferPassengerIdentity({ getRepository } as any, 'passenger', 'request', 'offer');
    if (approved) await expect(result).resolves.toBeUndefined();
    else await expect(result).rejects.toMatchObject({ response: { code: 'PASSENGER_KYC_REQUIRED', reason: 'driver_requirement' } });
    expect(getRepository).toHaveBeenCalledWith(KycDocument);
    expect(exists).toHaveBeenCalledWith({ where: { userId: 'passenger', status: KycStatus.APPROVED } });
  });
  it('uses a quiet invitation, not an assignment or an urgent ringtone', () => {
    expect(passengerIdentityOfferNotice(false)).toBeNull();
    const notice = passengerIdentityOfferNotice(true)!;
    expect(notice.data).toEqual({ requiresPassengerKyc: true });
    expect(notice.body).toContain('Votre demande reste ouverte');
  });
});
