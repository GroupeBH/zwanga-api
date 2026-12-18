import { resetRecoveredLoginProtection } from './login-recovery';

describe('proven login recovery Redis contract', () => {
  it.each([undefined, null, '0', -1, 1, [], {}])('fails closed on malformed unlock acknowledgement %#', async response => {
    const evaluate = jest.fn().mockResolvedValue(response);
    await expect(resetRecoveredLoginProtection({ getClient: () => ({ eval: evaluate }) } as any,
      '+243900000000')).rejects.toMatchObject({ status: 503 });
    expect(evaluate).toHaveBeenCalledTimes(3);
  });
  it('never leaks provider errors or retries an ambiguous deletion', async () => {
    const evaluate = jest.fn().mockRejectedValue(new Error('private Redis address'));
    await expect(resetRecoveredLoginProtection({ getClient: () => ({ eval: evaluate }) } as any,
      '+243900000000')).rejects.toThrow('Réinitialisation temporairement indisponible');
    expect(evaluate).toHaveBeenCalledTimes(3);
  });
});
