import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { AnalysisService } from './analysis.service.js';
import { QueryGate } from './query-gate.js';
import { stepsToInternal, type Step } from './recipe.js';

async function writeFixtureParquet(path: string, columns: string, values: string): Promise<void> {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    await connection.run(
      `COPY (SELECT * FROM (VALUES ${values}) AS t(${columns})) TO '${path.replace(/'/g, "''")}' (FORMAT PARQUET)`,
    );
  } finally {
    connection.closeSync();
  }
}

describe('AnalysisService: join / merge entre recursos (DuckDB real)', () => {
  let dir: string;
  let peoplePath: string;
  let expansionPath: string;
  let service: AnalysisService;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ibero-join-test-'));
    peoplePath = join(dir, 'people.parquet');
    expansionPath = join(dir, 'expansion.parquet');
    await writeFixtureParquet(
      peoplePath,
      'folio, municipio, ingreso',
      "(1, 'Centro', 1000.0::DOUBLE), (2, 'Centro', 2000.0::DOUBLE), (3, 'Norte', 3000.0::DOUBLE)",
    );
    await writeFixtureParquet(expansionPath, 'folio, factor', '(1, 4), (2, 2)');

    service = new AnalysisService();
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function recipeFrom(steps: Step[]) {
    return stepsToInternal(steps);
  }

  it('INNER JOIN descarta las filas sin match en el otro resource', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'inner', onLeft: 'folio', onRight: 'folio' } },
    ]);

    const result = await service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]);

    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((r) => r.folio).sort()).toEqual([1, 2]);
  });

  it('LEFT JOIN conserva las filas sin match, con NULL del lado derecho', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'left', onLeft: 'folio', onRight: 'folio' } },
    ]);

    const result = await service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]);

    expect(result.rows).toHaveLength(3);
    const folio3 = result.rows.find((r) => r.folio === 3);
    expect(folio3?.factor).toBeNull();
  });

  it('join + compute: aplica el factor de expansión de la fuente cruzada (caso real de la encuesta)', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'inner', onLeft: 'folio', onRight: 'folio' } },
      { op: 'compute', params: { left: 'ingreso', right: 'factor', as: 'ingreso_ponderado' } },
    ]);

    const result = await service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]);

    const byFolio = Object.fromEntries(result.rows.map((r) => [r.folio, r.ingreso_ponderado]));
    expect(byFolio[1]).toBe(4000); // 1000 * 4
    expect(byFolio[2]).toBe(4000); // 2000 * 2
    expect(result.rows).toHaveLength(2); // folio 3 sigue sin aparecer (inner join)
  });

  it('join + group_by + aggregate: agrupa el resultado ya cruzado (equivalente a lo que hacía ckanext-duckdb)', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'left', onLeft: 'folio', onRight: 'folio' } },
      { op: 'compute', params: { left: 'ingreso', right: 'factor', as: 'ingreso_ponderado' } },
      { op: 'group_by', params: { columns: ['municipio'] } },
      { op: 'aggregate', params: { func: 'SUM', column: 'ingreso', as: 'total_ingreso' } },
    ]);

    const result = await service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]);

    const centro = result.rows.find((r) => r.municipio === 'Centro');
    const norte = result.rows.find((r) => r.municipio === 'Norte');
    expect(centro?.total_ingreso).toBe(3000); // 1000 + 2000
    expect(norte?.total_ingreso).toBe(3000); // solo folio 3
  });

  it('writeRecipeResult persiste un parquet con el join ya aplicado, legible después', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'inner', onLeft: 'folio', onRight: 'folio' } },
    ]);
    const destPath = join(dir, 'result.parquet');

    await service.writeRecipeResult(peoplePath, recipe, destPath, [{ alias: 'expansion', path: expansionPath }]);
    const check = await service.runQuery(destPath, 'SELECT * FROM data ORDER BY folio');

    expect(check.rows).toHaveLength(2);
    expect(check.rows[0].factor).toBe(4);
  });

  it('columna inexistente en el join produce un BadRequestException con mensaje enmascarado (sin rutas de disco)', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'inner', onLeft: 'columna_que_no_existe', onRight: 'folio' } },
    ]);

    await expect(
      service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]),
    ).rejects.toMatchObject({ status: 400 });

    try {
      await service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]);
      throw new Error('no debería llegar aquí');
    } catch (err: any) {
      expect(err.message).not.toContain(dir);
    }
  });

  it('filtering a numeric column with text returns invalid_value without internal details (SDI-97)', async () => {
    const recipe = recipeFrom([{ op: 'filter', params: { column: 'folio', operator: '>', value: 'abc' } }]);

    await expect(service.runRecipe(peoplePath, recipe, null)).rejects.toMatchObject({
      response: {
        code: 'recipe_execution_failed',
        reason: 'invalid_value',
        message: 'The value "abc" is not a valid integer for this column.',
        params: { value: 'abc', expectedType: 'integer' },
      },
    });
  });

  it('a join on a missing column returns unknown_column with the column name (SDI-97)', async () => {
    const recipe = recipeFrom([
      { op: 'join', params: { resourceId: 'expansion', alias: 'expansion', type: 'inner', onLeft: 'no_such_column', onRight: 'folio' } },
    ]);

    await expect(
      service.runRecipe(peoplePath, recipe, null, [{ alias: 'expansion', path: expansionPath }]),
    ).rejects.toMatchObject({ response: { reason: 'unknown_column', params: { column: 'no_such_column' } } });
  });

  describe('the join key and other shared columns appear once (SDI-103)', () => {
    const joinStep = (type: string): Step => ({
      op: 'join',
      params: { resourceId: 'expansion', alias: 'expansion', type, onLeft: 'folio', onRight: 'folio' },
    });
    const sources = () => [{ alias: 'expansion', path: expansionPath }];

    it.each(['inner', 'left'])('%s join returns each column once', async (type) => {
      const result = await service.runRecipe(peoplePath, recipeFrom([joinStep(type)]), null, sources());
      expect(result.columns).toEqual(['folio', 'municipio', 'ingreso', 'factor']);
    });

    it.each<[string, Step]>([
      ['group by', { op: 'group_by', params: { columns: ['folio'] } }],
      ['filter', { op: 'filter', params: { column: 'folio', operator: '>', value: 1 } }],
      ['sort', { op: 'sort', params: { column: 'folio', dir: 'desc' } }],
      ['compute', { op: 'compute', params: { left: 'folio', right: 'factor', as: 'x' } }],
      ['aggregate', { op: 'aggregate', params: { func: 'MAX', column: 'folio', as: 'max_folio' } }],
    ])('the join key works in a later %s step', async (_name, step) => {
      await expect(service.runRecipe(peoplePath, recipeFrom([joinStep('inner'), step]), null, sources())).resolves.toBeDefined();
    });

    it('left join keeps the main resource key for unmatched rows', async () => {
      const result = await service.runRecipe(
        peoplePath,
        recipeFrom([joinStep('left'), { op: 'sort', params: { column: 'folio', dir: 'asc' } }]),
        null,
        sources(),
      );
      expect(result.rows.map((r) => [r.folio, r.factor])).toEqual([[1, 4], [2, 2], [3, null]]);
    });

    it('writeRecipeResult writes each column once', async () => {
      const destPath = join(dir, 'joined.parquet');
      await service.writeRecipeResult(peoplePath, recipeFrom([joinStep('inner')]), destPath, sources());
      const schema = await service.describeSchema(destPath);
      expect(schema.map((c) => c.name)).toEqual(['folio', 'municipio', 'ingreso', 'factor']);
    });
  });

  it.each<[string, string, Step[]]>([
    ['filter with a date on a number column', 'invalid_value', [{ op: 'filter', params: { column: 'ingreso', operator: '<', value: '2020-01-01' } }]],
    ['compute multiplying a text column', 'incompatible_types', [{ op: 'compute', params: { left: 'municipio', right: 2, as: 'x' } }]],
    ['aggregate summing a text column', 'incompatible_types', [
      { op: 'group_by', params: { columns: ['folio'] } },
      { op: 'aggregate', params: { func: 'SUM', column: 'municipio', as: 'total' } },
    ]],
    ['sort by a missing column', 'unknown_column', [{ op: 'sort', params: { column: 'no_such_column', dir: 'asc' } }]],
  ])('%s returns reason %s with an English message and no SQL (SDI-97)', async (_name, reason, steps) => {
    try {
      await service.runRecipe(peoplePath, recipeFrom(steps), null);
      throw new Error('should have failed');
    } catch (err: any) {
      expect(err.response.reason).toBe(reason);
      expect(err.response.message).not.toMatch(/SELECT|LINE \d|Error:|parquet/i);
    }
  });

  it('a SQL syntax error returns syntax_error without echoing the query (SDI-97)', async () => {
    await expect(service.runQuery(peoplePath, 'SELECT FROM WHERE data')).rejects.toMatchObject({
      response: { code: 'query_execution_failed', reason: 'syntax_error', message: 'The SQL query has a syntax error.' },
    });
  });

  it('a user query cannot read any file but its own Parquet (SDI-89)', async () => {
    // parquet_scan slips past the keyword list; DuckDB must refuse it on its own.
    await expect(service.runQuery(peoplePath, `SELECT * FROM parquet_scan('${dir}/*.parquet')`)).rejects.toBeDefined();
    await expect(service.runQuery(peoplePath, "SELECT * FROM sniff_csv('/etc/hosts')")).rejects.toBeDefined();
    expect((await service.runQuery(peoplePath, 'SELECT COUNT(*) AS n FROM data')).rows).toHaveLength(1);
  });
});

describe('AnalysisService: Parquet crudo del armonizador (DuckDB real)', () => {
  let dir: string;
  const service = new AnalysisService();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ibero-raw-test-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('streamInternalRows devuelve las filas tal como se escribieron, en orden y como texto', async () => {
    const path = join(dir, 'raw.parquet');
    const rows = Array.from({ length: 12_000 }, (_, i) => ({
      c0: String(i).padStart(5, '0'),
      c1: i % 2 === 0 ? 'Hñähñu' : '',
    }));

    await service.writeRowsToParquet(['c0', 'c1'], rows, path);
    const read: unknown[][] = [];
    let chunks = 0;
    for await (const chunk of service.streamInternalRows(path, 'SELECT c0, c1 FROM data')) {
      read.push(...chunk);
      chunks++;
    }

    // Más filas que MAX_ROWS, en varios bloques: la lectura no se trunca.
    expect(chunks).toBeGreaterThan(1);
    expect(read).toHaveLength(12_000);
    expect(read[0]).toEqual(['00000', 'Hñähñu']);
    expect(read[11_999]).toEqual(['11999', '']);
  });

  it('writeRowsToParquet escribe como número las columnas declaradas (sumables en un análisis)', async () => {
    const path = join(dir, 'typed.parquet');
    const rows = [
      { g: 'A', n: ' 2 ', f: '1.5', t: '01' },
      { g: 'A', n: '3', f: '1e1', t: null },
      { g: 'B', n: null, f: '-0.5', t: '02' },
    ];

    await service.writeRowsToParquet(['g', 'n', 'f', 't'], rows, path, {
      n: 'BIGINT',
      f: 'DOUBLE',
    });

    const schema = await service.describeSchema(path);
    expect(schema).toEqual([
      { name: 'g', type: 'VARCHAR' },
      { name: 'n', type: 'BIGINT' },
      { name: 'f', type: 'DOUBLE' },
      { name: 't', type: 'VARCHAR' },
    ]);
    const result = await service.runQuery(
      path,
      'SELECT g, SUM(n) AS n, SUM(n * f) AS nf FROM data GROUP BY g ORDER BY g',
    );
    expect(result.rows).toEqual([
      { g: 'A', n: '5', nf: 33 },
      { g: 'B', n: null, nf: null },
    ]);
  });
});

describe('AnalysisService: metadata in the Parquet footer (KV_METADATA)', () => {
  let dir: string;
  const service = new AnalysisService();
  // User text: quotes, backslashes, line breaks, accents and an emoji must survive as they are.
  const value = JSON.stringify({
    name: "EDAD d'algo \\ \"x\"",
    codes: ['999', "'; DROP TABLE x; --"],
    note: 'línea 1\nlínea 2 · Población 🙂',
  });

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ibero-kv-test-'));
    await service.writeRowsToParquet(['c0'], [{ c0: 'a' }, { c0: 'b' }], join(dir, 'a.parquet'));
    await service.writeRowsToParquet(['c0'], [{ c0: 'c' }], join(dir, 'b.parquet'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the pairs in the same COPY as the data, with one part', async () => {
    const dest = join(dir, 'one.parquet');
    await service.copyInternalQueryToParquet(
      [{ alias: 'a', path: join(dir, 'a.parquet') }],
      ['SELECT c0 FROM a'],
      dest,
      { socialdata_metadata: value },
    );
    expect(await service.readKvMetadata(dest)).toEqual({ socialdata_metadata: value });
    expect((await service.runQuery(dest, 'SELECT c0 FROM data')).rows).toEqual([{ c0: 'a' }, { c0: 'b' }]);
  });

  it('with several parts the final file has them, in order', async () => {
    const dest = join(dir, 'two.parquet');
    await service.copyInternalQueryToParquet(
      [
        { alias: 'a', path: join(dir, 'a.parquet') },
        { alias: 'b', path: join(dir, 'b.parquet') },
      ],
      ['SELECT c0 FROM a', 'SELECT c0 FROM b'],
      dest,
      { socialdata_metadata: value },
    );
    expect(await service.readKvMetadata(dest)).toEqual({ socialdata_metadata: value });
    expect((await service.runQuery(dest, 'SELECT c0 FROM data')).rows.map((r) => r.c0)).toEqual(['a', 'b', 'c']);
  });

  it('without pairs the footer has none', async () => {
    const dest = join(dir, 'none.parquet');
    await service.copyInternalQueryToParquet(
      [{ alias: 'a', path: join(dir, 'a.parquet') }],
      ['SELECT c0 FROM a'],
      dest,
    );
    expect(await service.readKvMetadata(dest)).toEqual({});
  });
});

describe('AnalysisService with a QueryGate (DuckDB real)', () => {
  let dir: string;
  let parquet: string;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ibero-gate-test-'));
    parquet = join(dir, 'one.parquet');
    const { DuckDBInstance } = await import('@duckdb/node-api');
    const db = await DuckDBInstance.create(':memory:');
    const c = await db.connect();
    await c.run(`COPY (SELECT 1 AS a) TO '${parquet}'`);
    c.closeSync();
    db.closeSync();
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('releases the slot when opening a DuckDB connection fails', async () => {
    const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 100, queryTimeoutMs: 5_000 });
    const service = new AnalysisService(undefined, gate);
    const connect = vi.spyOn(DuckDBInstance.prototype, 'connect')
      .mockRejectedValueOnce(new Error('Connection initialization failed'));
    try {
      await expect(service.runQuery(parquet, 'SELECT a FROM data')).rejects.toThrow();
      expect(gate.stats).toEqual({ running: 0, waiting: 0 });
      expect((await service.runQuery(parquet, 'SELECT a FROM data')).rows).toEqual([{ a: 1 }]);
    } finally {
      connect.mockRestore();
    }
  });

  it('stops the running query when nobody waits for it, runs none of the next ones and frees its slot', async () => {
    const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 5_000, queryTimeoutMs: 60_000 });
    const service = new AnalysisService(undefined, gate);
    const slow = 'SELECT sum(hash(x)) FROM range(100000000000) t(x)';
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 200);
    const started = Date.now();
    await expect(service.runInternalQueries(parquet, [slow, slow], null, gone.signal)).rejects.toMatchObject({
      response: { code: 'request_cancelled' },
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(gate.stats).toEqual({ running: 0, waiting: 0 });
    expect(await service.runInternalQueries(parquet, ['SELECT a FROM data'])).toEqual([[[1]]]);
  });

  it('stops a query that runs past the timeout with 408 query_timeout and frees its slot', async () => {
    const gate = new QueryGate({ maxConcurrent: 1, queueTimeoutMs: 5_000, queryTimeoutMs: 300 });
    const service = new AnalysisService(undefined, gate);
    const started = Date.now();
    await expect(
      service.runQuery(parquet, 'SELECT sum(hash(x)) FROM range(100000000000) t(x)'),
    ).rejects.toMatchObject({ response: { code: 'query_timeout' } });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(gate.stats).toEqual({ running: 0, waiting: 0 });
    expect((await service.runQuery(parquet, 'SELECT a FROM data')).rows).toEqual([{ a: 1 }]);
  });
});
