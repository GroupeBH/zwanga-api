import { ValidationPipe } from '@nestjs/common';
import { AdminLoginDto, LoginDto } from './dto/auth.dto';
import { loginPhone } from './login-phone';

describe('login phone identity (raw input, including implicit conversion)', () => {
  it.each([
    '0810000000',
    '+243810000000',
    '00243810000000',
    '243810000000',
    ' 081 000 0000 ',
  ])('normalizes %s to the same account', (phone) => {
    expect(loginPhone(phone)).toBe('+243810000000');
  });
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    transformOptions: { enableImplicitConversion: true },
  });
  for (const metatype of [LoginDto, AdminLoginDto]) {
    describe(metatype.name, () => {
      const credentials =
        metatype === LoginDto
          ? { pin: '1234' }
          : { password: 'Test-only-password' };
      it.each([
        810000000,
        ['0810000000'],
        { phone: '0810000000' },
        null,
        undefined,
        true,
        '',
        'a'.repeat(65),
      ])(
        'rejects non-string or malformed identity %# before authentication',
        async (phone) => {
          await expect(
            pipe.transform(
              { ...credentials, phone },
              { type: 'body', metatype },
            ),
          ).rejects.toThrow();
        },
      );
      it('keeps valid clients compatible', async () => {
        await expect(
          pipe.transform(
            { ...credentials, phone: '0810000000' },
            { type: 'body', metatype },
          ),
        ).resolves.toMatchObject({ phone: '+243810000000' });
      });
    });
  }
});
