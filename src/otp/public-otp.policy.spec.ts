import { HttpException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { UsersService } from '../users/users.service';
import { PhoneVerificationContext } from '../users/dto/user.dto';
import { UserRole, UserStatus } from '../users/entities/user.entity';

const phone = '+243890000001';
const ip = '192.0.2.1';
const user = { id: 'synthetic', phone, isActive: true, role: UserRole.PASSENGER, status: UserStatus.ACTIVE };

describe.each(['pin_reset', 'update', 'registration'])('public SMS request %s', (flow) => {
  function mockFlow() {
    const findOne = jest.fn();
    const query = jest.fn().mockResolvedValue([]);
    const reservePublicRequest = jest.fn();
    const sendOtp = jest.fn();
    const service = Object.assign(Object.create(AuthService.prototype), {
      userRepository: { findOne, manager: { query } },
      otpService: { reservePublicRequest, sendOtp, validitySeconds: () => 300 },
    });
    const request = () => flow === 'pin_reset'
      ? AuthService.prototype.requestPinResetOtp.call(service, { phone }, ip)
      : UsersService.prototype.sendPhoneVerificationOtp.call(service, {
        phone, context: flow === 'registration'
          ? PhoneVerificationContext.REGISTRATION : PhoneVerificationContext.UPDATE,
      }, ip);
    return { findOne, query, reservePublicRequest, sendOtp, request };
  }

  it.each([409, 429, 503])('keeps delivery failure %i indistinguishable from ineligibility', async status => {
    const f = mockFlow();
    f.findOne.mockResolvedValueOnce(flow === 'registration' ? user : null)
      .mockResolvedValueOnce(flow === 'registration' ? null : user);
    f.sendOtp.mockRejectedValue(new HttpException('private', status));
    const first = await f.request();
    expect(f.sendOtp).not.toHaveBeenCalled();
    expect(await f.request()).toEqual(first);
    expect(f.sendOtp).toHaveBeenCalledTimes(1);
    expect(f.reservePublicRequest).toHaveBeenCalledTimes(2);
    expect(f.reservePublicRequest).toHaveBeenCalledWith(phone, ip);
  });

  it('returns a public rate limit before any account lookup or paid send', async () => {
    const f = mockFlow();
    f.reservePublicRequest.mockRejectedValue(new HttpException('wait', 429));
    await expect(f.request()).rejects.toMatchObject({ status: 429 });
    expect(f.findOne).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
    expect(f.sendOtp).not.toHaveBeenCalled();
  });
});
