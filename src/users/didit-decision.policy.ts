import type { ConfigService } from '@nestjs/config';
import { diditObject } from './kyc-evidence/didit-archive.policy';
import { areLegalNamesEquivalent } from './legal-identity.util';

function layers(payload: unknown) {
  const root = diditObject(payload);
  const data = diditObject(root.data);
  return [root, data, diditObject(root.decision), diditObject(data.decision)];
}

export function configuredDiditWorkflow(config: ConfigService) {
  return (
    config.get<string>('DIDIT_WORKFLOW_ID')?.trim() ||
    config.get<string>('DIDIT_KYC_WORKFLOW_ID')?.trim()
  );
}

// A provider response can omit the workflow on subsequent polls. The only
// fallback is the binding already established for that exact session.
export function matchesDiditWorkflow(
  config: ConfigService,
  payload: unknown,
  bound?: string | null,
) {
  const expected = configuredDiditWorkflow(config);
  const ids = layers(payload)
    .flatMap((p) => [p.workflow_id, p.workflowId])
    .filter((id) => id != null);
  if (bound) ids.push(bound);
  return Boolean(expected && ids.length && ids.every((id) => id === expected));
}

export function requiresIdentityReview(
  payload: unknown,
  user: { firstName?: string | null; lastName?: string | null },
  warningCodes: string[],
) {
  if (
    warningCodes.some(
      (code) =>
        code.includes('NAME_MISMATCH') || code.includes('DUPLICATE_DOCUMENT'),
    )
  )
    return true;
  for (const layer of layers(payload)) {
    if (!Array.isArray(layer.id_verifications)) continue;
    for (const value of layer.id_verifications) {
      const document = diditObject(value);
      if (Array.isArray(document.matches) && document.matches.length)
        return true;
      for (const [actual, expected] of [
        [document.first_name, user.firstName],
        [document.last_name, user.lastName],
      ] as const) {
        if (
          typeof actual === 'string' &&
          actual.trim() &&
          !areLegalNamesEquivalent(actual, expected)
        )
          return true;
      }
    }
  }
  return false;
}
