import { expect, it, vi } from 'vitest';
import type { AnalysesService } from '../analyses/analyses.service.js';
import type { AnalysisService } from '../analysis/analysis.service.js';
import type { ResourcesService } from '../datasets/resources.service.js';
import { AnalysisTemplatesService } from './analysis-templates.service.js';
import { QualityCache } from './quality-cache.js';

const count = (column: string) => ({ column, valid: 1, unspecified: 0, notApplicable: 0 });

it('keeps each edition of each file apart and lets the least recently used one go', () => {
  const cache = new QualityCache(2);
  cache.add('r1', undefined, [count('A')]);
  cache.add('r1', 'e1', [count('B')]);
  cache.add('r1', undefined, [count('C')]);
  expect([...cache.get('r1', undefined).keys()]).toEqual(['A', 'C']);
  cache.add('r2', undefined, [count('D')]);
  expect(cache.get('r1', 'e1').size).toBe(0);
  expect(cache.get('r1', undefined).size).toBe(2);
});

it('counts only what is asked and was not counted before; a cancelled count is not kept', async () => {
  const run = vi.fn(async (_path: string, queries: string[]) =>
    queries.map((sql) => [[5, ...(sql.match(/FILTER/g) ?? []).map(() => 1)]]));
  const service = new AnalysisTemplatesService(
    { findOne: async () => ({ sourceMetadata: null }), resolveFilePath: async () => 'f' } as unknown as ResourcesService,
    { runInternalQueries: run, describeSchema: async () => [{ name: 'A' }, { name: 'B' }, { name: 'C' }] } as unknown as AnalysisService,
    {} as AnalysesService,
  );
  const names = async (columns?: string[]) => (await service.quality('d', 'r', { columns })).columns.map((c) => c.column);
  run.mockRejectedValueOnce(new Error('cancelled'));
  await expect(names(['A'])).rejects.toThrow('cancelled');
  expect(await names(['A'])).toEqual(['A']);
  expect(await names(['A'])).toEqual(['A']);
  expect(run).toHaveBeenCalledTimes(2);
  expect(await names(['B', 'A'])).toEqual(['A', 'B']);
  expect(run.mock.lastCall![1].join()).not.toContain('"A"');
  expect(await names()).toEqual(['A', 'B', 'C']);
  expect(run).toHaveBeenCalledTimes(4);
  await expect(names(['Z'])).rejects.toMatchObject({ response: { code: 'resource_quality_column_unknown' } });
});
