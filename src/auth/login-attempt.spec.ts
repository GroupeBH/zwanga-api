import { BadRequestException, HttpException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { RedisService } from '../common/services/redis.service';
import { loginAttemptKeys, protectPasswordLogin } from './login-attempt';
import { ACQUIRE_LOGIN_ATTEMPT, FINISH_LOGIN_ATTEMPT } from './login-attempt.scripts';

function fixture() {
  const evalScript = jest.fn().mockResolvedValue(0);
  const redis = { getClient: () => ({ eval: evalScript }) } as unknown as RedisService;
  const verify = jest.fn().mockResolvedValue({ id: 'verified-account' });
  return { redis, evalScript, verify, run: (phone: any = '0900000000') => protectPasswordLogin(redis, phone, verify) };
}

describe('progressive login protection contract', () => {
  it.each(['0900000000', '+243900000000', '00243900000000', '243900000000', ' 090 000 0000 '])(
    'uses one hashed account and canonical verification identity for %s', async phone => {
      const f = fixture(); await f.run(phone);
      const keys = loginAttemptKeys('+243900000000');
      expect(f.verify).toHaveBeenCalledWith('+243900000000');
      expect(f.evalScript).toHaveBeenNthCalledWith(1, ACQUIRE_LOGIN_ATTEMPT, { keys, arguments: [expect.any(String)] });
      expect(f.evalScript).toHaveBeenNthCalledWith(2, FINISH_LOGIN_ATTEMPT, { keys, arguments: [
        f.evalScript.mock.calls[0][1].arguments[0], 'success',
      ] });
      expect(new Set(keys.map(key => key.match(/\{([^}]+)\}/)![1])).size).toBe(1);
      expect(keys.join()).not.toContain('900000000');
    });

  it.each([null, undefined, 900000000, ['0900000000'], {}, true, '', 'a'.repeat(65)])(
    'rejects invalid identities before Redis and SQL %#', async value => {
      const f = fixture();
      // Avoid the default argument for undefined.
      await expect(protectPasswordLogin(f.redis, value as any, f.verify)).rejects.toBeInstanceOf(BadRequestException);
      expect(f.evalScript).not.toHaveBeenCalled(); expect(f.verify).not.toHaveBeenCalled();
    });

  it('counts a credential rejection once and preserves the existing 401 before the threshold', async () => {
    const f = fixture(), error = new UnauthorizedException('Invalid credentials');
    f.verify.mockRejectedValue(error);
    await expect(f.run()).rejects.toBe(error);
    expect(f.evalScript.mock.calls[1][1].arguments[1]).toBe('failure');
    expect(f.evalScript).toHaveBeenCalledTimes(2);
  });

  it('reports the fifth failure as a retryable 429', async () => {
    const f = fixture(); f.verify.mockRejectedValue(new UnauthorizedException());
    f.evalScript.mockResolvedValueOnce(0).mockResolvedValueOnce(30000);
    await expect(f.run()).rejects.toMatchObject({ status: 429,
      response: { code: 'LOGIN_TEMPORARILY_LIMITED', retryAfterSeconds: 30 } });
  });

  it.each([1, 1000, 29999, 900000])('rejects a blocked/in-flight attempt before SQL without extending TTL (%d)', async wait => {
    const f = fixture(); f.evalScript.mockResolvedValue(wait);
    await expect(f.run()).rejects.toMatchObject({ status: 429, response: { retryAfterSeconds: Math.ceil(wait / 1000) } });
    expect(f.verify).not.toHaveBeenCalled(); expect(f.evalScript).toHaveBeenCalledTimes(1);
  });

  it.each([new BadRequestException(), new ServiceUnavailableException(), new Error('SQL unavailable')])(
    'releases only its lease on a non-credential failure %#', async error => {
      const f = fixture(); f.verify.mockRejectedValue(error);
      await expect(f.run()).rejects.toBe(error);
      expect(f.evalScript.mock.calls[1][1].arguments[1]).toBe('abort');
    });

  it.each([undefined, null, '0', NaN, Infinity, -1, 0.5, 900001, [], {}])(
    'fails closed on a malformed acquisition response %#', async result => {
      const f = fixture(); f.evalScript.mockResolvedValue(result);
      await expect(f.run()).rejects.toMatchObject({ status: 503, response: { code: 'LOGIN_PROTECTION_UNAVAILABLE' } });
      expect(f.verify).not.toHaveBeenCalled();
    });

  it.each(['success', 'failure', 'abort'])('does not return a credential on failed/expired %s completion', async mode => {
    const f = fixture();
    if (mode !== 'success') f.verify.mockRejectedValue(mode === 'failure' ? new UnauthorizedException() : new Error());
    f.evalScript.mockResolvedValueOnce(0).mockResolvedValueOnce(-1);
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
    expect(f.evalScript).toHaveBeenCalledTimes(2);
  });

  it('never retries an ambiguous Redis write or leaks its error', async () => {
    const f = fixture(); f.evalScript.mockRejectedValue(new Error('redis://private-address credential'));
    await expect(f.run()).rejects.toThrow('Connexion momentanément indisponible');
    expect(f.evalScript).toHaveBeenCalledTimes(1); expect(f.verify).not.toHaveBeenCalled();
  });

  it.each(['success', 'abort'])('refuses an unexpected positive %s completion', async mode => {
    const f = fixture();
    if (mode === 'abort') f.verify.mockRejectedValue(new Error('DB error'));
    f.evalScript.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    await expect(f.run()).rejects.toMatchObject({ status: 503 });
  });

  it('does not return success before Redis confirms the lease outcome', async () => {
    const f = fixture();
    f.evalScript.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('timeout after apply'));
    await expect(f.run()).rejects.toBeInstanceOf(HttpException);
    expect(f.evalScript).toHaveBeenCalledTimes(2);
  });
});
