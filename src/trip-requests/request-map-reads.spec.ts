import { Logger } from '@nestjs/common';
import { RequestMapReads } from './request-map-reads';

describe('map read budget', () => {
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

  it('coalesces overlapping reads by owner and request, releases errors and caps concurrent reads', async () => {
    jest.useFakeTimers();
    const warning = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const reads = new RequestMapReads();
    const searchMap = jest.fn().mockRejectedValueOnce(new Error('synthetic')).mockResolvedValue({});
    const service = { searchMap } as any;
    const first = reads.read(service, 'owner-a', 'id');
    expect(reads.read(service, 'owner-a', 'id')).toBe(first);
    const other = reads.read(service, 'owner-b', 'id');
    expect(other).not.toBe(first);
    const rest = Array.from({ length: 10 }, (_, i) => reads.read(service, 'owner-b', 'request' + i));
    expect(reads.read(service, 'owner-a', 'next')).toBeUndefined();
    expect(reads.read(service, 'owner-b', 'id')).toBe(other);
    expect(searchMap).toHaveBeenCalledTimes(12);
    await expect(first).rejects.toThrow('synthetic');
    await Promise.all([other, ...rest]);
    await reads.read(service, 'owner-a', 'id');
    await reads.read(service, 'owner-b', 'id');
    reads.sent(400);
    expect(searchMap).toHaveBeenCalledTimes(14);
    jest.advanceTimersByTime(60_000);
    expect(warning).toHaveBeenCalledTimes(1);
    const line = warning.mock.calls[0][0] as string;
    expect(line).not.toMatch(/owner-|synthetic|request0/);
    expect(JSON.parse(line.slice('REQUEST_MAP '.length))).toMatchObject({
      reads: 14, shared: 2, deferred: 1, failed: 1, frames: 1, vehicleBytes: 400,
    });
    reads.flush();
    expect(warning).toHaveBeenCalledTimes(1);
  });
});
