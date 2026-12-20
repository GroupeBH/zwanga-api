import type { StoreSyncJob } from './store.entities';
import type { StoreJobTask, StorePlatform } from './store.types';

type Job = Pick<StoreSyncJob, 'id' | 'platform' | 'task' | 'state' | 'completedAt' | 'errorCode'>;
type Alert = {
  id: string;
  platform: StorePlatform;
  task: StoreJobTask;
  severity: 'warning' | 'critical';
  code: string;
};

export function storeImportAlerts(
  latest: Job[],
  reportPlatforms: StorePlatform[],
  now = Date.now(),
): Alert[] {
  const alerts: Alert[] = [];
  for (const job of latest) {
    const { id, platform, task, state, errorCode } = job;
    if (state === 'failed' || state === 'unknown' || state === 'unavailable') {
      alerts.push({
        id, platform, task,
        severity: state === 'unavailable' ? 'warning' : 'critical',
        code: errorCode ?? state,
      });
    } else if (
      state === 'succeeded' &&
      task !== 'connection' && task !== 'reply' && task !== 'analytics_request' &&
      (!job.completedAt || now - job.completedAt.getTime() > 36 * 3600000)
    ) {
      alerts.push({
        id: `stale:${platform}:${task}`, platform, task,
        code: 'STORE_DATA_STALE_OR_MISSING', severity: 'warning',
      });
    }
  }
  for (const platform of reportPlatforms) {
    // A connection check, review or catalog import says nothing about downloads.
    if (!latest.some((j) => j.platform === platform && j.task === 'reports')) {
      alerts.push({
        id: `missing:${platform}:reports`, platform, task: 'reports',
        code: 'STORE_REPORTS_NEVER_IMPORTED', severity: 'warning',
      });
    }
  }
  return alerts;
}
