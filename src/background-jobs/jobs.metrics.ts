import type { JobEvent } from './jobs.runtime';
import { isFailureCategory } from './job-failure';

export function jobMetrics(event: JobEvent, environment = 'local') {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(environment))
    throw new Error('JOBS_METRICS_ENVIRONMENT_INVALID');
  const dimensions = {
    Service: 'background-jobs',
    Environment: environment,
    ...(event.queue ? { Queue: event.queue } : {}),
  };
  const metrics =
    event.event === 'heartbeat'
      ? { Heartbeat: 1 }
      : event.event === 'queue-metrics'
        ? {
            WaitingJobs: event.waiting ?? 0,
            FailedJobs: event.failed ?? 0,
            OldestWaitingSeconds: event.oldestWaitingSeconds ?? 0,
          }
        : { Errors: 1 };
  // No spread of raw events: only fixed, non-sensitive fields are serialized.
  return {
    ...dimensions,
    ...metrics,
    event: event.event,
    ...(event.event === 'job-failed' && isFailureCategory(event.category) ? { category: event.category } : {}),
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: 'Zwanga/BackgroundJobs',
          Dimensions: [Object.keys(dimensions)],
          Metrics: Object.keys(metrics).map((Name) => ({ Name })),
        },
      ],
    },
  };
}
