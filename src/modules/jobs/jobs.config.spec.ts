import { describe, expect, it } from 'vitest';
import {
  JOBS_QUEUE,
  JobsConfigError,
  SMALL_IMPORTS_QUEUE,
  redisConnection,
  redisUrl,
  routeSmallImport,
  safeRedisUrl,
  workerConcurrency,
  workerQueue,
} from './jobs.config.js';

describe('redisUrl', () => {
  it('defaults to the docker-compose Redis on host port 6380', () => {
    expect(redisUrl({})).toBe('redis://localhost:6380');
    expect(redisUrl({ REDIS_URL: '  ' })).toBe('redis://localhost:6380');
  });

  it('accepts redis:// and rediss:// URLs', () => {
    expect(redisUrl({ REDIS_URL: 'redis://cache:6379/2' })).toBe(
      'redis://cache:6379/2',
    );
    expect(redisUrl({ REDIS_URL: 'rediss://user:pw@cache:6380' })).toBe(
      'rediss://user:pw@cache:6380',
    );
  });

  it('rejects other values', () => {
    expect(() => redisUrl({ REDIS_URL: 'localhost:6379' })).toThrow(
      JobsConfigError,
    );
    expect(() => redisUrl({ REDIS_URL: 'http://localhost:6379' })).toThrow(
      JobsConfigError,
    );
    expect(() => redisUrl({ REDIS_URL: 'not a url' })).toThrow(JobsConfigError);
  });
});

describe('workerConcurrency', () => {
  it('defaults to 1', () => {
    expect(workerConcurrency({})).toBe(1);
  });

  it('reads WORKER_CONCURRENCY', () => {
    expect(workerConcurrency({ WORKER_CONCURRENCY: '3' })).toBe(3);
  });

  it('rejects values that are not a positive integer', () => {
    for (const value of ['0', '-1', '1.5', 'two', '1e2']) {
      expect(() => workerConcurrency({ WORKER_CONCURRENCY: value })).toThrow(
        JobsConfigError,
      );
    }
  });
});

describe('small import routing', () => {
  const enabled = { SMALL_IMPORT_QUEUE_ENABLED: 'true' };

  it('opts in only finished, bounded plain CSV uploads', () => {
    expect(routeSmallImport(120n, 'csv', {})).toBe(false);
    expect(routeSmallImport(0n, 'csv', enabled)).toBe(false);
    expect(routeSmallImport(1024n ** 2n, 'csv', enabled)).toBe(true);
    expect(routeSmallImport(1024n ** 2n + 1n, 'csv', enabled)).toBe(false);
    expect(routeSmallImport(120n, 'csv_gz', enabled)).toBe(false);
    expect(routeSmallImport(120n, 'dbf', enabled)).toBe(false);
  });

  it('keeps worker selection independent of the API flag', () => {
    expect(workerQueue(enabled)).toBe(JOBS_QUEUE);
    expect(workerQueue({ WORKER_QUEUE: 'small-imports' })).toBe(SMALL_IMPORTS_QUEUE);
    expect(() => workerQueue({ WORKER_QUEUE: 'small-imports', WORKER_CONCURRENCY: '2' }))
      .toThrow(JobsConfigError);
    expect(() => workerQueue({ WORKER_QUEUE: 'typo' })).toThrow(JobsConfigError);
  });
});

describe('safeRedisUrl', () => {
  it('hides the password', () => {
    expect(safeRedisUrl('redis://user:secret@cache:6379')).toBe(
      'redis://user:***@cache:6379',
    );
    expect(safeRedisUrl('redis://localhost:6380')).toBe(
      'redis://localhost:6380',
    );
  });
});

describe('redisConnection', () => {
  it('lets blocking commands wait for Redis, as BullMQ workers require', () => {
    expect(redisConnection({})).toEqual({
      url: 'redis://localhost:6380',
      maxRetriesPerRequest: null,
    });
  });
});
