/** Versioned technical wake-ups only. Business payloads remain in the SQL outboxes. */
export const JOBS = [
  { name: 'sms-marketing-v1', every: 10_000 },
  { name: 'kyc-evidence-v1', every: 60_000 },
  { name: 'profile-name-review-v1', every: 60_000 },
  { name: 'app-updates-v1', every: 30_000 },
  { name: 'ongoing-trip-expiry-v1', every: 300_000 },
  { name: 'kyc-review-sync-v1', every: 60_000 },
  { name: 'store-imports-v1', every: 30_000 },
  { name: 'safety-admin-sms-v1', every: 10_000 },
] as const;
export type JobName = (typeof JOBS)[number]['name'];
export type JobHandlers = Record<JobName, () => Promise<void>>;
