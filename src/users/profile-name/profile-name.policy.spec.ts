import { validate } from 'class-validator';
import {
  IsPlausibleProfileName,
  assertProfileNames,
  profileNameFingerprint,
  profileNameIssue,
} from './profile-name.policy';

describe('conservative profile name checks', () => {
  it.each([
    'XZCXZCXZ',
    'ZXCXZC',
    'xzCxzC',
    'AAAAAA',
    'John123',
    '🙃',
    '---',
    '',
    ' ',
    'QWERTY',
    'azertyuiop',
    'Asdfghjkl',
    'zxcvbnm',
    'TestUser',
    'FirstName',
    'A'.repeat(101),
    'Jean\u202EJean',
  ])('rejects obvious junk: %s', (name) =>
    expect(profileNameIssue(name)).not.toBeNull(),
  );

  it.each([
    'EUGÈNE',
    'Bosuku Buania',
    'Ng',
    'Li',
    'N’Goma',
    "O'Neill",
    'Jean-Luc',
    'Tshibwabwa',
    'José',
    'Jose\u0301',
    '王',
    'محمد',
    'Иван',
    'J.',
    'Ana María',
    'A',
    'Björk',
    '  Jean  Pierre ',
    'Th',
    'Mw',
    'Test',
  ])(
    'preserves international, short, accented and uppercase names: %s',
    (name) => expect(profileNameIssue(name)).toBeNull(),
  );

  it('does not echo the suspicious name in its error and identifies the invalid field', () => {
    try {
      assertProfileNames('Jean', 'ZXCXZC');
      throw Error('expected rejection');
    } catch (error) {
      expect(error.getResponse()).toMatchObject({
        code: 'PROFILE_NAME_INVALID',
        field: 'lastName',
      });
      expect(JSON.stringify(error.getResponse())).not.toContain('ZXCXZC');
    }
  });
  it('uses the same rule at the DTO boundary', async () => {
    class Dto {
      @IsPlausibleProfileName() firstName: string;
    }
    expect(
      await validate(Object.assign(new Dto(), { firstName: 'XZCXZCXZ' })),
    ).toHaveLength(1);
    expect(
      await validate(Object.assign(new Dto(), { firstName: 'Eugène' })),
    ).toHaveLength(0);
  });
  it('fingerprints normalized names without embedding them', () => {
    expect(profileNameFingerprint(' XZCXZCXZ ', 'ZXCXZC')).toBe(
      profileNameFingerprint('xzcxzcxz', 'zxcxzc'),
    );
    expect(profileNameFingerprint('Jean', 'Ng')).not.toBe(
      profileNameFingerprint('Jean', 'Li'),
    );
    expect(profileNameFingerprint('Jean', 'Ng')).toMatch(/^[a-f0-9]{64}$/);
  });
});
