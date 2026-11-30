import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { createServer } from 'node:http';
import { WorkerModule } from './worker.module';
import { bullJobsEnabled, jobsSettings } from './jobs.config';
import { JobEvent, JobsRuntime } from './jobs.runtime';
import { jobMetrics } from './jobs.metrics';
import { SmsDeliveryService } from '../sms-marketing/sms.delivery';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { ProfileNameReviewService } from '../users/profile-name/profile-name-review.service';

export function reportJobEvent(event: JobEvent) {
  // Fixed schema, no raw exception/job data; EMF does not need CloudWatch API IAM.
  console.log(
    JSON.stringify(
      jobMetrics(event, process.env.BULLMQ_METRICS_ENVIRONMENT || 'local'),
    ),
  );
}

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['error', 'warn'],
    abortOnError: false,
  });
  const config = app.get(ConfigService);
  if (!bullJobsEnabled(config)) {
    await app.close();
    throw new Error('BULLMQ_WORKER_DISABLED');
  }
  const runtime = new JobsRuntime(
    jobsSettings(config),
    {
      'sms-marketing-v1': () => app.get(SmsDeliveryService).tick(),
      'kyc-evidence-v1': () => app.get(KycEvidenceService).tick(),
      'profile-name-review-v1': () => app.get(ProfileNameReviewService).tick(),
    },
    reportJobEvent,
  );
  const server = createServer((req, res) => {
    const known = req.method === 'GET' && req.url === '/health/live';
    res.writeHead(known ? (runtime.healthy() ? 200 : 503) : 404, {
      'Cache-Control': 'no-store',
    });
    res.end(known && runtime.healthy() ? 'ok' : 'unavailable');
  });
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    if (server.listening) server.close();
    // Fargate allows 120 s. Unfinished KYC work remains recoverable by SQL lease.
    const timer = setTimeout(() => process.exit(1), 110_000);
    timer.unref();
    await runtime.stop();
    await app.close();
    clearTimeout(timer);
  };
  process.once('SIGTERM', () => void stop());
  process.once('SIGINT', () => void stop());
  try {
    await runtime.start();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(5201, '127.0.0.1', resolve);
    });
  } catch {
    await stop();
    throw new Error('BACKGROUND_WORKER_STARTUP_FAILED');
  }
}
if (require.main === module)
  void bootstrap().catch(() => {
    console.error('BACKGROUND_WORKER_STARTUP_FAILED');
    process.exit(1);
  });
