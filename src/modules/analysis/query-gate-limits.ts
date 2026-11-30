import type { QueryGateLimits } from './query-gate.js';

const DEFAULTS: QueryGateLimits = { maxConcurrent: 2, queueTimeoutMs: 30_000, queryTimeoutMs: 120_000 };

/**
 * `API_DUCKDB_MAX_CONCURRENT`, `API_DUCKDB_QUEUE_TIMEOUT_MS` and `API_DUCKDB_QUERY_TIMEOUT_MS`.
 * Size maxConcurrent so that maxConcurrent × API_DUCKDB_MEMORY_LIMIT fits in the server's RAM.
 */
export function queryGateLimits(env: NodeJS.ProcessEnv): QueryGateLimits {
  return {
    maxConcurrent: positiveInt(env, 'API_DUCKDB_MAX_CONCURRENT', DEFAULTS.maxConcurrent),
    queueTimeoutMs: positiveInt(env, 'API_DUCKDB_QUEUE_TIMEOUT_MS', DEFAULTS.queueTimeoutMs),
    queryTimeoutMs: positiveInt(env, 'API_DUCKDB_QUERY_TIMEOUT_MS', DEFAULTS.queryTimeoutMs),
  };
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got "${raw}".`);
  }
  return value;
}
