import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { JOBS_QUEUE, SMALL_IMPORTS_QUEUE } from './jobs.config.js';
import { JobsService } from './jobs.service.js';

const queues = vi.hoisted(() => new Map<string, { add: Mock; close: Mock }>());
vi.mock('bullmq', () => ({
  Queue: class {
    private readonly jobs = new Map();
    readonly getJob = vi.fn(async (id: string) => this.jobs.get(id));
    readonly add = vi.fn(async (name: string, _data: unknown, opts: { jobId: string }) => {
      const job = {
        id: opts.jobId, name, timestamp: 100, processedOn: 110,
        getState: async () => 'active',
      };
      this.jobs.set(job.id, job);
      return job;
    });
    readonly remove = vi.fn(async (id: string) => this.jobs.delete(id));
    readonly close = vi.fn(async () => {});
    readonly on = vi.fn();

    constructor(name: string) {
      queues.set(name, this);
    }
  },
}));

describe('JobsService import queues', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    queues.clear();
  });

  it('keeps job IDs and retries on the recorded queue after the producer flag is disabled', async () => {
    const jobs = new JobsService();
    const small = { id: 'small', smallQueue: true };
    await expect(jobs.addImport(small))
      .resolves.toBe('small');
    await jobs.addImport({ id: 'legacy', smallQueue: false });
    expect(queues.get(SMALL_IMPORTS_QUEUE)?.add).toHaveBeenCalledWith(
      'harmonizerImport', { importId: 'small' }, { jobId: 'small' },
    );
    expect(queues.get(JOBS_QUEUE)?.add).toHaveBeenCalledWith(
      'harmonizerImport', { importId: 'legacy' }, { jobId: 'legacy' },
    );
    vi.stubEnv('SMALL_IMPORT_QUEUE_ENABLED', 'false');
    await expect(jobs.status(small.id, small.smallQueue)).resolves.toMatchObject({
      state: 'active', startedAt: 110,
    });
    await jobs.remove(small.id, small.smallQueue);
    await expect(jobs.status(small.id, small.smallQueue)).resolves.toBeNull();
    await jobs.addImport(small);
    expect(queues.get(SMALL_IMPORTS_QUEUE)?.add).toHaveBeenCalledTimes(2);
    expect(queues.get(JOBS_QUEUE)?.add).toHaveBeenCalledTimes(1);
    await expect(jobs.status('small')).resolves.toBeNull();
    await jobs.onModuleDestroy();
    expect(queues.get(JOBS_QUEUE)?.close).toHaveBeenCalledOnce();
    expect(queues.get(SMALL_IMPORTS_QUEUE)?.close).toHaveBeenCalledOnce();
  });
});
