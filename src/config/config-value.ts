export type EnvironmentValues = Record<string, unknown>;

/** Error messages contain variable names only, never credentials or raw values. */
export function invalidConfiguration(key: string): never {
  throw new Error(`Invalid runtime configuration: ${key}`);
}

export function positiveInteger(
  env: EnvironmentValues,
  key: string,
  fallback: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string' && typeof raw !== 'number')
    return invalidConfiguration(key);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum)
    return invalidConfiguration(key);
  return value;
}

export function optionalUrl(
  env: EnvironmentValues,
  key: string,
  protocols: string[],
): void {
  const raw = env[key];
  if (raw === undefined || raw === '') return;
  try {
    if (typeof raw !== 'string') return invalidConfiguration(key);
    const url = new URL(raw);
    if (!protocols.includes(url.protocol) || !url.hostname)
      return invalidConfiguration(key);
  } catch {
    return invalidConfiguration(key);
  }
}

export function requireValue(env: EnvironmentValues, key: string): void {
  if (typeof env[key] !== 'string' || !env[key].trim())
    invalidConfiguration(key);
}
