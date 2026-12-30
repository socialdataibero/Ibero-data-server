import { ServiceUnavailableException } from '@nestjs/common';
import { QueryGate } from './query-gate.js';
import { queryGateLimits } from './query-gate-limits.js';

describe('QueryGate', () => {
  it('runs up to maxConcurrent at once and hands the slot to the next in line', async () => {
    const gate = new QueryGate({ maxConcurrent: 2, queueTimeoutMs: 1_000, queryTimeoutMs: 1_000 });
    const a = await gate.acquire();
    await gate.acquire();
    let thirdIn = false;
    const third = gate.acquire().then((release) => {
      thirdIn = true;
      return release;
    });
    await Promise.resolve();
    expect(thirdIn).toBe(false);
    expect(gate.stats).toEqual({ running: 2, waiting: 1 });
    a();
    (await third)();
    expect(thirdIn).toBe(true);
    expect(gate.stats).toEqual({ running: 1, waiting: 0 });
  });

  it('answers 503 server_busy when the wait is too long, and frees nothing it did not take', async () => {
    const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 20, queryTimeoutMs: 1_000 });
    const first = await gate.acquire();
    await expect(gate.acquire()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(gate.stats).toEqual({ running: 1, waiting: 0 });
    first();
    first(); // releasing twice must not open an extra slot
    expect(gate.stats).toEqual({ running: 0, waiting: 0 });
  });

  it('a request nobody waits for leaves the line without taking a slot', async () => {
    const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 1_000, queryTimeoutMs: 1_000 });
    const first = await gate.acquire();
    const gone = new AbortController();
    const second = expect(gate.acquire(gone.signal)).rejects.toMatchObject({ response: { code: 'request_cancelled' } });
    const third = gate.acquire();
    expect(gate.stats).toEqual({ running: 1, waiting: 2 });
    gone.abort();
    await second;
    expect(gate.stats).toEqual({ running: 1, waiting: 1 });
    first();
    (await third)();
    await expect(gate.acquire(gone.signal)).rejects.toMatchObject({ status: 499 });
    expect(gate.stats).toEqual({ running: 0, waiting: 0 });
  });

  it('reads its limits from the environment and rejects bad values', () => {
    expect(queryGateLimits({})).toEqual({ maxConcurrent: 2, queueTimeoutMs: 30_000, queryTimeoutMs: 120_000 });
    expect(queryGateLimits({ API_DUCKDB_MAX_CONCURRENT: '3' }).maxConcurrent).toBe(3);
    expect(() => queryGateLimits({ API_DUCKDB_QUERY_TIMEOUT_MS: '0' })).toThrow();
  });

  it('observes immediate grants and both outcomes of a queued acquisition', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    try {
      const observeWait = vi.fn();
      const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 20, queryTimeoutMs: 1_000 }, observeWait);
      const first = await gate.acquire();
      const next = gate.acquire();
      vi.advanceTimersByTime(10);
      first();
      const release = await next;
      const timeout = expect(gate.acquire()).rejects.toBeInstanceOf(ServiceUnavailableException);
      vi.advanceTimersByTime(20);
      await timeout;
      release();
      expect(observeWait.mock.calls).toEqual([
        ['granted', 0],
        ['granted', 10],
        ['timed_out', 20],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
