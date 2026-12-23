import { Logger } from '@nestjs/common';
import type { TripRequestsService } from './trip-requests.service';

type Snapshot = Awaited<ReturnType<TripRequestsService['searchMap']>>;

const empty = () => ({
  reads: 0, shared: 0, deferred: 0, failed: 0, readMs: 0, maxReadMs: 0,
  frames: 0, vehicleBytes: 0,
});

/** Share only overlapping reads by the same owner. Never retain a completed result. */
export class RequestMapReads {
  private readonly pending = new Map<string, Promise<Snapshot>>();
  private readonly log = new Logger('RequestMap');
  private timer?: NodeJS.Timeout;
  private stats = empty();

  read(requests: TripRequestsService, owner: string, id: string): Promise<Snapshot> | undefined {
    this.timer ??= setTimeout(() => this.flush(), 60_000).unref();
    const key = JSON.stringify([owner, id]);
    const current = this.pending.get(key);
    if (current) {
      this.stats.shared++;
      return current;
    }
    if (this.pending.size >= 12) {
      this.stats.deferred++;
      return;
    }
    const start = performance.now();
    const result = requests.searchMap(owner, id).catch(error => {
      this.stats.failed++;
      throw error;
    }).finally(() => {
      this.pending.delete(key);
      const elapsed = Math.round(performance.now() - start);
      this.stats.reads++;
      this.stats.readMs += elapsed;
      this.stats.maxReadMs = Math.max(this.stats.maxReadMs, elapsed);
    });
    this.pending.set(key, result);
    return result;
  }

  sent(bytes: number) {
    this.stats.frames++;
    this.stats.vehicleBytes += bytes;
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { reads, deferred, failed, frames } = this.stats;
    if (reads || deferred || failed || frames) {
      const summary = 'REQUEST_MAP ' + JSON.stringify(this.stats);
      if (deferred || failed) this.log.warn(summary);
      else this.log.log(summary);
    }
    this.stats = empty();
  }
}
