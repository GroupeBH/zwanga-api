import * as bcrypt from 'bcrypt';

/** Public dummy bcrypt values, not credentials. Match the usual work factor
 * of the route when no hash exists; never authorize on a dummy comparison.
 * This removes the no-bcrypt timing shortcut, not every statistical side channel
 * (legacy accounts may still have different work factors).
 */
export async function verifyStoredPassword(
  candidate: string, hash: string | null | undefined, fallbackCost: 10 | 12 = 10,
): Promise<boolean> {
  const dummy = `$2b$${fallbackCost}$${'.'.repeat(53)}`;
  const valid = await bcrypt.compare(candidate, hash || dummy);
  return Boolean(hash && valid);
}
