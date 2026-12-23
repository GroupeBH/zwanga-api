import { permitsCreditActivationDelivery } from './credit-activation.policy';

describe('credit activation delivery policy (N44)', () => {
  it.each(['returned', 'rejected', '', 'unknown', 'DELIVERED'])(
    'refuses %s even for an authorized document advance',
    (state) => {
      expect(permitsCreditActivationDelivery('document', state, true)).toBe(
        false,
      );
    },
  );
  it.each(['pending', 'processing'])(
    'preserves %s document advances only with explicit permission',
    (state) => {
      expect(permitsCreditActivationDelivery('document', state, true)).toBe(
        true,
      );
      expect(permitsCreditActivationDelivery('document', state, false)).toBe(
        false,
      );
      for (const kind of ['phone', 'vehicle', 'equipment'])
        expect(permitsCreditActivationDelivery(kind, state, true)).toBe(false);
    },
  );
  it.each(['document', 'phone', 'vehicle', 'equipment'])(
    'preserves delivered %s activation without requiring the advance option',
    (kind) => {
      expect(permitsCreditActivationDelivery(kind, 'delivered', false)).toBe(
        true,
      );
      expect(permitsCreditActivationDelivery(kind, 'returned', true)).toBe(
        false,
      );
    },
  );
  it('does not interpret truthy malformed legacy options as authorization', () => {
    for (const flag of ['false', 1, null, undefined])
      expect(
        permitsCreditActivationDelivery('document', 'pending', flag as unknown as boolean),
      ).toBe(false);
  });
});
