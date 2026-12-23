import * as bcrypt from 'bcrypt';
import { verifyStoredPassword } from './password-verification';

jest.mock('bcrypt', () => {
  const actual = jest.requireActual('bcrypt');
  return { ...actual, compare: jest.fn(actual.compare) };
});

describe('missing-password verification work', () => {
  beforeEach(() => {
    jest.mocked(bcrypt.compare).mockReset();
    jest.mocked(bcrypt.compare).mockImplementation(jest.requireActual('bcrypt').compare);
  });
  it.each([10, 12] as const)('uses valid bcrypt work factor %d without authorizing a missing hash', async cost => {
    const compare = jest.mocked(bcrypt.compare);
    await expect(verifyStoredPassword('1234', null, cost)).resolves.toBe(false);
    const hash = compare.mock.calls[0][1] as string;
    expect(hash).toHaveLength(60);
    expect(bcrypt.getRounds(hash)).toBe(cost);
  });
  it('never treats a positive dummy comparison as authentication', async () => {
    jest.mocked(bcrypt.compare).mockImplementation(async () => true);
    await expect(verifyStoredPassword('anything', undefined)).resolves.toBe(false);
  });
  it('preserves verification of an actual stored hash', async () => {
    const hash = await bcrypt.hash('test-only', 10);
    await expect(verifyStoredPassword('test-only', hash)).resolves.toBe(true);
    await expect(verifyStoredPassword('wrong', hash)).resolves.toBe(false);
  });
});
