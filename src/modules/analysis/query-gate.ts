import { HttpException, ServiceUnavailableException } from '@nestjs/common';

export interface QueryGateLimits {
  /** DuckDB queries running at once; the rest wait in line. */
  maxConcurrent: number;
  /** How long a query may wait for a free slot before the API answers 503. */
  queueTimeoutMs: number;
  /** How long a query may run before it is interrupted. */
  queryTimeoutMs: number;
}

type QueueWaitObserver = (outcome: 'granted' | 'timed_out' | 'cancelled', waitMs: number) => void;

/** The client closed the connection, so nobody reads this answer (499, as nginx calls it). */
export function requestCancelled(): HttpException {
  return new HttpException({ code: 'request_cancelled', message: 'The client stopped waiting for the answer.' }, 499);
}

/**
 * Keeps a few heavy users from taking the whole API down: each API query opens its own DuckDB
 * (up to `API_DUCKDB_MEMORY_LIMIT` and `API_DUCKDB_THREADS`), so without a cap N slow queries
 * use N times that memory and every core. Memory is bounded by maxConcurrent × memory limit.
 */
export class QueryGate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    readonly limits: QueryGateLimits,
    private readonly observeWait?: QueueWaitObserver,
  ) {}

  /**
   * Waits for a slot and returns the function that frees it (call it exactly once). `signal`
   * leaves the line when it aborts.
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw requestCancelled();
    if (this.running < this.limits.maxConcurrent) {
      this.running++;
      this.observeWait?.('granted', 0);
      return this.releaser();
    }
    const queuedAt = this.observeWait ? performance.now() : 0;
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        const index = this.waiting.indexOf(grant);
        if (index >= 0) this.waiting.splice(index, 1);
      };
      const cancel = () => {
        leave();
        this.observeWait?.('cancelled', performance.now() - queuedAt);
        reject(requestCancelled());
      };
      const grant = () => {
        leave();
        this.observeWait?.('granted', performance.now() - queuedAt);
        resolve();
      };
      const timer = setTimeout(() => {
        leave();
        this.observeWait?.('timed_out', performance.now() - queuedAt);
        reject(
          new ServiceUnavailableException({
            code: 'server_busy',
            message: 'The server is busy with other queries. Try again in a moment.',
          }),
        );
      }, this.limits.queueTimeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      this.waiting.push(grant);
    });
    // The slot was handed over by the query that finished, so `running` already counts this one.
    return this.releaser();
  }

  get stats(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    };
  }
}
