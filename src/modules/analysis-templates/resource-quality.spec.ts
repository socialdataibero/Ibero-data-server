import { DuckDBInstance } from '@duckdb/node-api';
import { expect, it } from 'vitest';
import { resourceQuality } from './resource-quality.js';
import type { SourceMetadata } from '../harmonizer/source-metadata.js';

it('counts across editions beyond a 200-value profile, with an edition-specific code and legacy nulls', async () => {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    await connection.run(`
      CREATE VIEW data AS
      SELECT 'First' AS _dataset, 2000 AS _year, CAST(i AS VARCHAR) AS code, 34 AS age FROM range(250) t(i)
      UNION ALL VALUES
        ('First', 2000, '999', NULL),
        ('First', 2000, NULL, NULL),
        ('Second', 2010, '999', NULL),
        ('Second', 2010, chr(9), 45)
    `);
    const execute = async (queries: string[]) => {
      const results: unknown[][][] = [];
      for (const query of queries) results.push((await connection.runAndReadAll(query)).getRowsJson() as unknown[][]);
      return results;
    };
    const metadata: SourceMetadata = {
      version: 2,
      title: 'Survey',
      source: null,
      design: null,
      unit: null,
      unitPlural: null,
      total: null,
      editions: [
        { id: 'e1', name: 'First', year: 2000, design: null, unit: null, coverage: null, weight: null, certainty: null },
        { id: 'e2', name: 'Second', year: 2010, design: null, unit: null, coverage: null, weight: null, certainty: null, missingCodes: { code: [] } },
      ],
      columns: [
        { name: '_dataset', type: 'VARCHAR' },
        { name: '_year', type: 'BIGINT' },
        { name: 'code', type: 'VARCHAR', missingCodes: ['999'], missingCodesAreNull: false },
        { name: 'age', type: 'BIGINT', missingCodes: ['999'], missingCodesAreNull: true },
      ],
      origin: null,
    };
    expect(await resourceQuality(metadata, [], 'e1', execute)).toEqual(expect.arrayContaining([
      { column: 'code', valid: 250, unspecified: 1, notApplicable: 1 },
      { column: 'age', valid: 250, unspecified: null, notApplicable: null },
    ]));
    expect(await resourceQuality(metadata, [], undefined, execute)).toEqual(expect.arrayContaining([
      { column: 'code', valid: 251, unspecified: 1, notApplicable: 2 },
      { column: 'age', valid: 251, unspecified: null, notApplicable: null },
    ]));
    // Only the columns asked for are read, with the same counts.
    const read: string[] = [];
    const one = await resourceQuality(metadata, [], undefined, (queries) => {
      read.push(...queries);
      return execute(queries);
    }, new Set(['code']));
    expect(one).toEqual([{ column: 'code', valid: 251, unspecified: 1, notApplicable: 2 }]);
    expect(read.join()).not.toContain('"age"');
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
});
