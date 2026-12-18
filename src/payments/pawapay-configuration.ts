const kinds = ['DEPOSIT', 'PAYOUT'] as const;
type Operation = (typeof kinds)[number];

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** v2 active-conf returns a map in the sandbox and a list in the API examples.
 * Keep callback URLs and merchant data out of the client-facing projection. */
export function pawaPayOperationEntries(value: unknown) {
  const operations: { type: Operation; detail: Record<string, unknown> }[] = [];
  const entries: unknown[] = Array.isArray(value) ? value : [value];
  for (const raw of entries) {
    const entry = record(raw);
    if (!entry) continue;
    for (const type of kinds) {
      const detail =
        record(entry[type]) ??
        (entry.operationType === type ? entry : undefined);
      if (!detail) continue;
      operations.push({ type, detail });
    }
  }
  return operations;
}

export function pawaPayOperations(value: unknown) {
  return pawaPayOperationEntries(value).map(({ type, detail }) => ({
    type,
    status: detail.status,
    minAmount: detail.minAmount ?? detail.minTransactionLimit,
    maxAmount: detail.maxAmount ?? detail.maxTransactionLimit,
    decimalsInAmount: detail.decimalsInAmount,
    authType: detail.authType,
    pinPrompt: detail.pinPrompt,
    pinPromptInstructions: detail.pinPromptInstructions,
  }));
}

export function pawaPayOperation(value: unknown, kind: Operation) {
  const matches = pawaPayOperations(value).filter((op) => op.type === kind);
  return matches.length === 1 ? matches[0] : undefined;
}
