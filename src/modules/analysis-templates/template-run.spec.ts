import { readFileSync } from 'node:fs';
import { DuckDBInstance } from '@duckdb/node-api';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { describe, expect, it, vi } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata, type SourceMetadata } from '../harmonizer/source-metadata.js';
import { listTemplates } from './template-catalog.js';
import { resourceQuality } from './resource-quality.js';
import { templateMetadata, type VariableMetadata } from './template-metadata.js';
import { planQueries, planTemplate, runTemplate, type ResultRow, type TemplateRequest } from './template-run.js';

/**
 * The real validation case of the template proposal (annex B): the Census 2000 sample of
 * Aguascalientes, 87,507 records. The expected files were computed separately in Polars by
 * `propuesta_plantillas/caso_real_censo2000_ags/calcular_esperados_censo2000.py`; the input is
 * the extract prepared for the demo by `demo-plantillas/preparar.mjs` (numbers typed, blanks as
 * null, "not specified" codes kept) with the source metadata (version 2, as the harmonizer writes
 * it) of `metadatos-censo2000-ags.json`.
 */
const fixture = (name: string) =>
  fileURLToPath(new URL(`../../../test/fixtures/templates/${name}`, import.meta.url));
const PARQUET = fixture('censo2000_ags_demo.parquet');
const source = parseSourceMetadata(
  JSON.parse(readFileSync(fixture('metadatos-censo2000-ags.json'), 'utf8')),
)!;
const metadata = templateMetadata(source)!;
const analysis = new AnalysisService({ threads: '2' });
const run = (request: TemplateRequest) =>
  runTemplate(request, metadata, (queries, filter) => analysis.runInternalQueries(PARQUET, queries, filter));

it('reports all 1,449 unspecified indigenous-group responses from the Census Parquet', async () => {
  const columns = await resourceQuality(source, [], undefined, (queries) =>
    analysis.runInternalQueries(PARQUET, queries),
  );
  expect(columns.find((c) => c.column === 'PERETN')).toMatchObject({ unspecified: 1_449 });
  expect(columns.find((c) => c.column === 'EDAD')).toMatchObject({ unspecified: 190 });
});

it.each([
  { templateId: 'distribution', variable: 'ESCOLARIDAD', breakdowns: ['SEXO'] },
  { templateId: 'proportion', conditions: ['PERETN'], breakdowns: ['SEXO'] },
  { templateId: 'weighted_mean', measure: 'EDAD', breakdowns: ['HLENGUA'] },
])('uses the same $templateId queries for the default and explicit exclusion', (request) => {
  const queries = (input: TemplateRequest) =>
    planQueries(planTemplate(input, metadata)).queries.map(({ sql }) => sql);
  expect(queries(request)).toEqual(queries({ ...request, missing: 'exclude' }));
});

async function runSynthetic(
  view: string,
  request: TemplateRequest,
  meta = metadata,
  observe?: (answers: unknown[][][]) => void,
) {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    await connection.run(`CREATE VIEW data AS ${view}`);
    return await runTemplate(request, meta, async (queries) => {
      const answers: unknown[][][] = [];
      for (const sql of queries) answers.push((await connection.runAndReadAll(sql)).getRowsJson() as unknown[][]);
      observe?.(answers);
      return answers;
    });
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

it('uses only declared codes in the toggle and keeps the total-population proportion fixed', async () => {
  const v: VariableMetadata = {
    ...metadata,
    design: 'census',
    columns: [{ name: 'V', label: 'Variable', role: 'dichotomous', positiveValue: '1', missingCodes: ['99'] }],
    fileColumns: ['V'],
  };
  const data = "SELECT unnest(['1', ' 99 ', '98', NULL]) AS V";
  const proportion = { templateId: 'proportion', conditions: ['V'] };
  const distribution = { templateId: 'distribution', variable: 'V' };
  const [own, included, categories] = await Promise.all([
    runSynthetic(data, proportion, v),
    runSynthetic(data, { ...proportion, missing: 'include' }, v),
    runSynthetic(data, { ...distribution, missing: 'include' }, v),
  ]);
  expect(own.rows[0]).toMatchObject({ num: 1, den: 2, den_total: 4 });
  expect(included.rows[0]).toMatchObject({ num: 1, den: 3, den_total: 4 });
  expect(categories.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ corte_codigo: '99', num: 1, den: 3 }),
    expect.objectContaining({ corte_codigo: '98', num: 1, den: 3 }),
  ]));
});

describe('review fixes at the result boundary', () => {
  const request: TemplateRequest = { templateId: 'weighted_mean', measure: 'EDAD' };

  it.each([
    ['NULL::VARCHAR', "'p2'"],
    ["'S'", 'NULL::VARCHAR'],
    ['NULL::VARCHAR', 'NULL::VARCHAR'],
  ])('missing design values (%s, %s) retain estimates and warn about unavailable precision', async (stratum, psu) => {
    const result = await runSynthetic(`SELECT * FROM (VALUES (2, 1, 'S', 'p1'), (6, 1, ${stratum}, ${psu})) AS t(EDAD, FACTOR, ESTRATO, UPM)`, request);
    expect(result.rows[0]).toMatchObject({ num: 8, den: 2, ee: null });
    expect(result.warnings.map((w) => w.code)).toContain('precision_not_available');
  });

  it.each([[-1, 1], [0, 2]])('a mean of %s and %s with nonzero error warns about low precision', async (a, b) => {
    const result = await runSynthetic(`SELECT * FROM (VALUES (${a}, 1, 'S', 'p1'), (${b}, 1, 'S', 'p2')) AS t(EDAD, FACTOR, ESTRATO, UPM)`, request);
    expect(result.rows[0].ee).toBeCloseTo(1, 12);
    expect(result.warnings.map((w) => w.code)).toContain('low_precision');
  });

  const incomplete: VariableMetadata = {
    ...metadata,
    design: 'census',
    columns: [...metadata.columns, ...['G', 'A', 'B'].map((name) => ({
      name, label: name, role: 'category', categories: [{ code: '0', label: 'Zero' }],
    }))],
    fileColumns: [...metadata.fileColumns, 'G', 'A', 'B'],
  };

  it('rejects actual breakdown cardinality above 30 when the catalog omits observed codes', async () => {
    await expect(runSynthetic('SELECT 2 AS EDAD, CAST(i AS VARCHAR) AS A FROM range(31) AS t(i)', {
      ...request, breakdowns: ['A'],
    }, incomplete)).rejects.toMatchObject({ response: { code: 'template_too_many_categories' } });
  });

  it('rejects actual cells above the limit when the catalogs underestimate the result', async () => {
    await expect(runSynthetic(`SELECT 2 AS EDAD, CAST(g AS VARCHAR) AS G, CAST(a AS VARCHAR) AS A, CAST(b AS VARCHAR) AS B
      FROM range(60) AS gs(g) CROSS JOIN range(30) AS aa(a) CROSS JOIN range(30) AS bb(b)`, {
      ...request, group: 'G', breakdowns: ['A', 'B'],
    }, incomplete)).rejects.toMatchObject({ response: { code: 'template_too_many_cells' } });
  });
});

describe('distribution aggregation and cell preflight', () => {
  const request: TemplateRequest = { templateId: 'distribution', variable: 'V', group: 'G', breakdowns: ['A', 'B'] };
  const catalog = (n: number) => Array.from({ length: n }, (_, i) => ({ code: String(i), label: String(i) }));
  const census: VariableMetadata = {
    ...metadata,
    design: 'census',
    columns: [
      ...metadata.columns,
      ...[['V', 30], ['G', 32], ['A', 2], ['B', 12]].map(([name, levels]) => ({
        name: String(name), label: String(name), role: 'category', categories: catalog(Number(levels)),
      })),
    ],
    fileColumns: [...metadata.fileColumns, 'V', 'G', 'A', 'B'],
  };

  it('returns the estimated count and cap without querying the file', async () => {
    const execute = vi.fn();
    await expect(runTemplate(request, census, execute)).rejects.toMatchObject({
      status: 400,
      response: { code: 'template_too_many_cells', params: { cells: 57_120, cap: 50_000 } },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('counts a declared missing code in the estimate when it is included', async () => {
    const withMissing = {
      ...census,
      columns: census.columns.map((c) => {
        if (c.name === 'V') return { ...c, categories: catalog(27), missingCodes: ['26'] };
        return c;
      }),
    };
    const observe = vi.fn();
    const result = await runSynthetic('SELECT 0 AS V, 0 AS G, 0 AS A, 0 AS B', request, withMissing, observe);
    expect(result.rows).toHaveLength(8);
    expect(observe).toHaveBeenCalledTimes(1);

    const execute = vi.fn();
    await expect(runTemplate({ ...request, missing: 'include' }, withMissing, execute)).rejects.toMatchObject({
      response: { code: 'template_too_many_cells', params: { cells: 51_408, cap: 50_000 } },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it('takes the age pyramid by municipality of Oaxaca: 48,048 cells before running, 35,973 rows', async () => {
    const pyramid = { ...census, columns: [
      ...metadata.columns,
      { name: 'V', label: 'Edad', role: 'ordinal', categories: catalog(21) },
      { name: 'G', label: 'Municipio', role: 'geographic', geoLevel: 'municipio', categories: catalog(570) },
      { name: 'A', label: 'Sexo', role: 'category', categories: catalog(2) },
    ] } as VariableMetadata;
    const cells = 'FROM range(21) vs(v) CROSS JOIN range(570) gs(g) CROSS JOIN range(2) aa(a)';
    const result = await runSynthetic(`SELECT v AS V, g AS G, a AS A, 0 AS B ${cells}`, { ...request, breakdowns: ['A'] }, pyramid);
    expect(result.rows).toHaveLength(35_973);
    expect(listTemplates(pyramid)[1].inputs.find((i) => i.name === 'group')!.options.map((o) => o.column)).toContain('G');
    // The same catalog in a variable that is not a place is still over the limit of a group.
    const plain = { ...pyramid, columns: pyramid.columns.map((c) => (c.name === 'G' ? { ...c, role: 'category' } : c)) } as VariableMetadata;
    await expect(runTemplate({ ...request, breakdowns: ['A'] }, plain, vi.fn())).rejects.toMatchObject({
      response: { code: 'template_too_many_categories', params: { categories: 570, max: 50 } },
    });
  });

  it('returns only the footprint when observed codes exceed an incomplete catalog', async () => {
    const sparseCatalog = { ...census, columns: census.columns.map((c) => c.name === 'G' ? { ...c, categories: catalog(1) } : c) };
    const observe = vi.fn();
    await expect(runSynthetic(`SELECT v AS V, g AS G, a AS A, b AS B
      FROM range(10) vs(v) CROSS JOIN range(130) gs(g) CROSS JOIN range(2) aa(a) CROSS JOIN range(12) bb(b)`,
      request, sparseCatalog, observe)).rejects.toMatchObject({
      status: 400,
      response: { code: 'template_too_many_cells', params: { cells: 51_090, cap: 50_000 } },
    });
    expect(observe).toHaveBeenCalledExactlyOnceWith([[expect.any(Array)]]);
  });

  it('keeps global categories with zero cases and distinguishes an empty key from its subtotal', async () => {
    const result = await runSynthetic(`SELECT * FROM (VALUES
      ('0', '1', NULL, '0'), ('new', '1', '1', '0'), (NULL, '2', '1', '1')
    ) AS t(V, G, A, B)`, request, {
      ...census,
      columns: census.columns.map((c) => c.name === 'G' ? { ...c, categories: catalog(2) } : c),
    });
    const emptyKey = result.rows.filter((r) => r.grupo_codigo === '1' && r.desagregaciones.A === '' && r.desagregaciones.B === '0');
    expect(emptyKey.map((r) => [r.corte_codigo, r.num, r.den, r.casos, r.ee])).toEqual([
      ['0', 1, 1, 1, null], ['new', 0, 1, 1, null],
    ]);
    expect(emptyKey.map((r) => [r.casos_num, r.ee_num])).toEqual([[1, null], [0, null]]);
    const subtotals = result.rows.filter((r) => r.grupo_codigo === '1' && r.desagregaciones.A === null && r.desagregaciones.B === '0');
    expect(subtotals.map((r) => [r.corte_codigo, r.num, r.den])).toEqual([['0', 1, 2], ['new', 1, 2]]);
    expect(result.rows.some((r) => r.grupo_codigo === '2')).toBe(false);
  });

  const sample: VariableMetadata = {
    ...census,
    design: 'sample',
    certainty: { column: 'G', codes: ['2'] },
    columns: census.columns.map((c) => c.name === 'V'
      ? { ...c, missingCodes: ['99'], universeRule: { column: 'EDAD', min: 15 } }
      : c),
  };
  const sampleRows = `('a', '1', '1', 2, 'h1', '1', 20),
    ('b', '1', '1', 3, 'h1', '2', 20),
    ('99', '1', '0', 1, 'h1', '3', 20),
    ('a', '2', NULL, 1, 'h2', '1', 20),
    ('99', '2', NULL, 300, 'h2', '1', 10),
    ('a', '1', '1', 4, 'h3', '1', 20)`;

  it('uses the full stratum PSU count, singleton centering and certainty strata', async () => {
    const result = await runSynthetic(`SELECT * FROM (VALUES ${sampleRows}) AS t(V, G, A, FACTOR, ESTRATO, UPM, EDAD)`,
      { ...request, breakdowns: ['A'] }, sample);
    const at = (g: string) => result.rows.find((r) =>
      r.grupo_codigo === g && r.corte_codigo === 'a' && r.desagregaciones.A === null,
    )!;
    expect(at('1')).toMatchObject({ num: 6, den: 9, casos: 3, casos_num: 2 });
    // h1 contributes 52/9 and singleton h3 contributes 16/9, before dividing by den².
    expect(at('1').ee).toBeCloseTo(Math.sqrt(68 / 729), 12);
    // The total of «a»: 2, 0 and 0 in the PSUs of h1 (3/2 × (4 - 4/3) = 4) and 4 alone in h3 (16).
    expect(at('1').ee_num).toBeCloseTo(Math.sqrt(20), 12);
    expect(at('2').ee_num).toBeNull();
    expect(at('2')).toMatchObject({ num: 1, den: 1, casos: 1, ee: null });
    expect(result.texts.missing).toContain('1 registros');
  });

  it('warns when a PSU is missing even outside the question universe', async () => {
    const result = await runSynthetic(`SELECT * FROM (VALUES ${sampleRows}, ('b', '1', '0', 3, 'h4', NULL, 10))
      AS t(V, G, A, FACTOR, ESTRATO, UPM, EDAD)`, { ...request, breakdowns: ['A'] }, sample);
    expect(result.rows.find((r) => r.grupo_codigo === '1' && r.corte_codigo === 'a' && r.desagregaciones.A === null))
      .toMatchObject({ num: 6, den: 9, casos: 3, casos_num: 2, ee: null, ee_num: null });
    expect(result.warnings.map((w) => w.code)).toContain('precision_not_available');
  });
});

describe('places the source declares without enough sample', () => {
  // Municipality 1 has sample; 2 has none and nobody answered V there, but M is known; 3 has the
  // same code and an answer to V, so it is estimated as any other.
  const view = `SELECT * FROM (VALUES
    ('1', '1', 'x', 10, 'm', 2, 'h', '1'), ('1', '2', 'x', 20, 'm', 2, 'h', '2'),
    ('2', '9', 'x', 30, 'i', 2, 'h', '3'), ('2', NULL, 'x', 40, 'i', 2, 'h', '4'),
    ('3', '1', 'x', 50, 'i', 2, 'h', '5')) AS t(G, V, S, M, COB, W, H, U)`;
  const meta: VariableMetadata = {
    ...metadata,
    design: 'sample',
    certainty: { column: 'COB', codes: ['c'], insufficientCodes: ['i'] },
    columns: [
      { name: 'G', label: 'Municipio', role: 'geographic' },
      { name: 'V', label: 'V', role: 'dichotomous', positiveValue: '1', missingCodes: ['9'] },
      { name: 'S', label: 'S', role: 'category', categories: [{ code: 'x', label: 'X' }] },
      { name: 'M', label: 'M', role: 'measure' },
      { name: 'W', label: 'W', role: 'weight' },
      { name: 'H', label: 'H', role: 'stratum' },
      { name: 'U', label: 'U', role: 'psu' },
    ],
    fileColumns: ['G', 'V', 'S', 'M', 'COB', 'W', 'H', 'U'],
  };
  const of = (rows: ResultRow[], cve: string) => rows.filter((r) => !r.es_total && r.cve === cve);

  it.each(['exclude', 'include'] as const)('a proportion there is empty, never 0, with «%s», and the total still counts them', async (missing) => {
    const { rows } = await runSynthetic(view, { templateId: 'proportion', conditions: ['V'], group: 'G', breakdowns: ['S'], missing }, meta);
    expect(of(rows, '2')).toHaveLength(2);
    for (const r of of(rows, '2')) {
      expect(r).toMatchObject({
        num: null, den: null, den_total: null, proporcion: null, proporcion_total: null, ee: null, ee_num: null,
        precision: 'sin información', precision_total: 'sin información', precision_num: 'sin información',
        motivo: 'municipio sin muestra suficiente',
      });
    }
    expect(of(rows, '3')[0]).toMatchObject({ num: 2, den: 2, precision: 'baja' });
    expect(rows.find((r) => r.es_total)).toMatchObject({ num: 4, den_total: 10 });
  });

  it('a distribution keeps the rows of that place, to say so', async () => {
    const { rows } = await runSynthetic(view, { templateId: 'distribution', variable: 'V', group: 'G' }, meta);
    expect(of(rows, '2').map((r) => [r.num, r.precision])).toEqual([[null, 'sin información'], [null, 'sin información']]);
  });

  it('a figure whose variables were answered there is estimated', async () => {
    const { rows } = await runSynthetic(view, { templateId: 'weighted_mean', measure: 'M', group: 'G' }, meta);
    expect(of(rows, '2')[0]).toMatchObject({ promedio: 35, precision: 'baja' });
  });

  it('without the declaration, or grouping by something else, nothing changes', async () => {
    const plain = { ...meta, certainty: { column: 'COB', codes: ['c'] } };
    const { rows } = await runSynthetic(view, { templateId: 'proportion', conditions: ['V'], group: 'G' }, plain);
    expect(of(rows, '2')[0]).toMatchObject({ den: 0, precision: 'sin dato', proporcion_total: 0 });
    expect(planQueries(planTemplate({ templateId: 'proportion', conditions: ['V'], group: 'S' }, meta)).queries).toHaveLength(5);
  });
});

type Expected = Record<string, string>;
const expected = (name: string): Expected[] =>
  parse(readFileSync(fixture(name), 'utf8'), { columns: true }) as Expected[];
// In these files of the first round `casos` are the records of the numerator, today's `casos_num`.
const proportionExpected = expected('censo2000_ags_proporcion_esperado.csv');
const DISAGGREGATIONS = ['sexo', 'grupo_edad', 'escolaridad', 'actividad', 'ambito', 'habla'];
/** Rows where every disaggregation except `only` is «Todos». */
const allBut = (rows: Expected[], only?: string) =>
  rows.filter((r) => DISAGGREGATIONS.every((d) => r[d] === undefined || d === only || r[d] === 'Todos'));

const se = (v: number | null) => (v === null ? '' : v.toFixed(6));
const expectedSe = (v: string) => (v === '' ? '' : Number(v).toFixed(6));
const num = (v: string) => Number(v);

describe('proportion over the Census 2000 sample of Aguascalientes', () => {
  for (const [missing, escenario] of [
    ['exclude', 'excluir'],
    ['include', 'incluir'],
  ] as const) {
    it(`by municipality, both conditions, ${missing} "not specified"`, async () => {
      const result = await run({ templateId: 'proportion', conditions: ['HLENGUA', 'PERETN'], group: 'CVE_MUN', missing });
      const want = allBut(proportionExpected).filter((r) => r.escenario === escenario);
      expect(result.rows).toHaveLength(want.length);
      for (const w of want) {
        const got = result.rows.find((r) => r.criterio === w.criterio && r.cve === w.cve)!;
        expect(got, `${w.criterio} ${w.cve}`).toBeDefined();
        expect([got.nivel, got.nombre, got.num, got.den, got.den_total, got.casos_num]).toEqual([
          w.nivel,
          w.nombre,
          num(w.num),
          num(w.den),
          num(w.den_total),
          num(w.casos),
        ]);
        expect([se(got.ee), se(got.ee_total)]).toEqual([expectedSe(w.ee), expectedSe(w.ee_total)]);
      }
    });
  }

  it('the headline figure of the proposal (section 3.10)', async () => {
    const result = await run({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN' });
    const total = result.rows.find((r) => r.es_total)!;
    expect(total).toMatchObject({ nivel: 'entidad', cve: '01', nombre: 'Aguascalientes', num: 1793, den: 821364, den_total: 940778, casos_num: 148 });
    expect(se(total.ee)).toBe('0.000424');
    expect(result.texts.title).toBe('Habla lengua indígena por municipio');
    expect(result.texts.missing).toContain('266 registros');
  });

  for (const [column, disaggregation] of [
    ['SEXO', 'sexo'],
    ['GRUPO_EDAD', 'grupo_edad'],
    ['ACTIVIDAD', 'actividad'],
  ] as const) {
    it(`grouped by a non-geographic variable (${column}), with its "no aplica" and its total`, async () => {
      const result = await run({ templateId: 'proportion', conditions: ['HLENGUA'], group: column });
      const want = allBut(proportionExpected, disaggregation).filter(
        (r) => r.escenario === 'excluir' && r.nivel === 'entidad' && r.criterio.startsWith('Habla'),
      );
      expect(result.rows).toHaveLength(want.length);
      for (const w of want) {
        const label = w[disaggregation] === 'Todos' ? 'Todos' : w[disaggregation];
        const got = result.rows.find((r) => r.grupo === label) as ResultRow;
        expect(got, label).toBeDefined();
        expect([got.num, got.den, got.den_total, got.casos_num, se(got.ee), se(got.ee_total)]).toEqual([
          num(w.num),
          num(w.den),
          num(w.den_total),
          num(w.casos),
          expectedSe(w.ee),
          expectedSe(w.ee_total),
        ]);
      }
    });
  }

  it('flags groups with nobody in the universe instead of showing 0%', async () => {
    const result = await run({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'GRUPO_EDAD' });
    expect(result.rows.find((r) => r.grupo === '0 a 4 años')).toMatchObject({ den: 0, ee: null });
    expect(result.warnings.map((w) => w.code)).toContain('empty_universe');
  });
});

describe('distribution over the Census 2000 sample', () => {
  for (const [missing, escenario] of [
    ['exclude', 'excluir'],
    ['include', 'incluir'],
  ] as const) {
    it(`schooling by municipality, ${missing} "not specified"`, async () => {
      const result = await run({ templateId: 'distribution', variable: 'ESCOLARIDAD', group: 'CVE_MUN', missing });
      const want = allBut(expected('censo2000_ags_distribucion_esperado.csv')).filter((r) => r.escenario === escenario);
      expect(result.rows).toHaveLength(want.length);
      for (const w of want) {
        const got = result.rows.find((r) => r.cve === w.cve && r.corte === w.corte)!;
        expect(got, `${w.cve} ${w.corte}`).toBeDefined();
        expect([got.num, got.den, got.casos_num, se(got.ee)]).toEqual([num(w.num), num(w.den), num(w.casos), expectedSe(w.ee)]);
      }
      expect(result.texts.title).toBe('Personas según escolaridad por municipio');
    });
  }
});

describe('weighted mean over the Census 2000 sample', () => {
  it('age by municipality, always without the 190 records of unknown age', async () => {
    const result = await run({ templateId: 'weighted_mean', measure: 'EDAD', group: 'CVE_MUN' });
    const want = allBut(expected('censo2000_ags_promedio_esperado.csv'));
    expect(result.rows).toHaveLength(want.length);
    for (const w of want) {
      const got = result.rows.find((r) => r.cve === w.cve)!;
      expect([got.num, got.den, got.casos, se(got.ee)]).toEqual([num(w.num), num(w.den), num(w.casos), expectedSe(w.ee)]);
    }
    expect(result.texts.missing).toBe(
      'Se excluyen 190 registros con «No especificado» en edad. El promedio se calcula sólo con quienes tienen dato.',
    );
    expect(result.charts.recommended).toEqual(['lollipop']);
  });
});

describe('breakdowns over the Census 2000 sample', () => {
  const COLUMNS = { sexo: 'SEXO', grupo_edad: 'GRUPO_EDAD', escolaridad: 'ESCOLARIDAD', actividad: 'ACTIVIDAD', ambito: 'AMBITO', habla: 'HLENGUA' } as const;
  type Name = keyof typeof COLUMNS;
  /** Codes the expected files name differently from the catalog of the fixture. */
  const LABEL: Record<string, string> = {
    'habla|2': 'No habla (resto)',
    'escolaridad|': 'No aplica',
  };
  const labels = (result: Awaited<ReturnType<typeof run>>, row: ResultRow, name: Name) => {
    const d = result.dimensions.breakdowns.find((b) => b.column === COLUMNS[name]);
    const value = row.desagregaciones[COLUMNS[name]];
    return !d || value === null ? 'Todos' : LABEL[`${name}|${value}`] ?? d.categories.find((c) => c.code === value)!.label;
  };
  /** Every expected row split by exactly these, at the level `nivel`. */
  const wanted = (rows: Expected[], names: Name[], nivel: string) =>
    rows.filter((r) => r.nivel === nivel && DISAGGREGATIONS.every((d) => r[d] === undefined || (names.includes(d as Name) ? r[d] !== 'Todos' : r[d] === 'Todos')));

  const files = {
    proportion: ['censo2000_ags_proporcion_esperado.csv', { templateId: 'proportion', conditions: ['HLENGUA', 'PERETN'] }],
    distribution: ['censo2000_ags_distribucion_esperado.csv', { templateId: 'distribution', variable: 'ESCOLARIDAD' }],
    weighted_mean: ['censo2000_ags_promedio_esperado.csv', { templateId: 'weighted_mean', measure: 'EDAD' }],
  } as const;

  for (const [file, request] of Object.values(files)) {
    const all = expected(file);
    const present = (Object.keys(COLUMNS) as Name[]).filter((n) => all[0][n] !== undefined);
    const pairs = present.flatMap((a, i) => present.slice(i + 1).map((b) => [a, b]));
    const cases = [...present.map((n) => [n]), ...pairs].flatMap((names) =>
      ['entidad', 'municipio'].map((nivel) => ({ names, nivel, rows: wanted(all, names, nivel) })),
    );
    for (const { names, nivel, rows } of cases.filter((c) => c.rows.length > 0)) {
      for (const escenario of new Set(rows.map((r) => r.escenario))) {
        it(`${request.templateId} by ${names.join(' × ')}, ${nivel}, ${escenario ?? 'only'}`, async () => {
          const result = await run({
            ...request,
            conditions: 'conditions' in request ? [...request.conditions] : undefined,
            group: nivel === 'municipio' ? 'CVE_MUN' : null,
            breakdowns: names.map((n) => COLUMNS[n]),
            missing: escenario === 'incluir' ? 'include' : 'exclude',
          });
          const want = rows.filter((r) => r.escenario === escenario);
          // The breakdown of "habla" keeps "not specified" as a category, as the expected files do.
          const got = result.rows.filter(
            (r) => r.es_total === (nivel === 'entidad') && names.every((n) => r.desagregaciones[COLUMNS[n]] !== null),
          );
          const key = (r: ResultRow) => [r.criterio ?? '', r.cve, r.corte ?? '', ...names.map((n) => labels(result, r, n))].join('|');
          const byKey = new Map(got.map((r) => [key(r), r]));
          expect(got).toHaveLength(want.length);
          for (const w of want) {
            const k = [w.criterio ?? '', w.cve, w.corte ?? '', ...names.map((n) => w[n])].join('|');
            const g = byKey.get(k)!;
            expect(g, k).toBeDefined();
            // `casos_num` is empty in a mean, whose records are those of the denominator.
            expect([k, g.num, g.den, g.casos_num ?? g.casos, se(g.ee)]).toEqual([k, num(w.num), num(w.den), num(w.casos), expectedSe(w.ee)]);
            if (w.den_total !== undefined) expect([g.den_total, se(g.ee_total)]).toEqual([num(w.den_total), expectedSe(w.ee_total)]);
          }
        });
      }
    }
  }

  it('the parts of each breakdown add up to «Todos»', async () => {
    const result = await run({ templateId: 'proportion', conditions: ['HLENGUA'], breakdowns: ['SEXO', 'GRUPO_EDAD'] });
    const at = (sex: string | null, age: 'all' | 'parts') =>
      result.rows.filter((r) => r.desagregaciones.SEXO === sex && (r.desagregaciones.GRUPO_EDAD === null) === (age === 'all'));
    for (const sex of [null, '1', '2']) {
      expect(at(sex, 'parts').reduce((n, r) => n + r.num!, 0)).toBe(at(sex, 'all')[0].num);
      expect(at(sex, 'parts').reduce((n, r) => n + r.den_total!, 0)).toBe(at(sex, 'all')[0].den_total);
    }
  });

  it('cuts a measure into the groups declared in the harmonizer, equal to the prepared column', async () => {
    const cuts = [
      { from: 0, to: 4, label: '0 a 4 años' },
      { from: 5, to: 14, label: '5 a 14 años' },
      { from: 15, to: 29, label: '15 a 29 años' },
      { from: 30, to: 59, label: '30 a 59 años' },
      { from: 60, to: null, label: '60 años y más' },
    ];
    const withCuts = templateMetadata({
      ...source,
      columns: source.columns.map((c) => (c.name === 'EDAD' ? { ...c, disaggregation: { summable: true, cuts } } : c)),
    })!;
    const runCuts = (request: TemplateRequest) =>
      runTemplate(request, withCuts, (q, f) => analysis.runInternalQueries(PARQUET, q, f));
    const request = { templateId: 'proportion', conditions: ['HLENGUA'], breakdowns: ['SEXO'] };
    const figures = (r: Awaited<ReturnType<typeof run>>) =>
      r.rows.map((x) => [x.grupo, x.desagregaciones.SEXO, x.num, x.den, x.casos, se(x.ee)].join('|')).sort();
    expect(figures(await runCuts({ ...request, group: 'EDAD__grupos' }))).toEqual(
      figures(await run({ ...request, group: 'GRUPO_EDAD' })),
    );
    await expect(
      runCuts({ templateId: 'weighted_mean', measure: 'EDAD', breakdowns: ['EDAD__grupos'] }),
    ).rejects.toMatchObject({ response: { code: 'template_variable_in_two_roles' } });
  });

  it.each([
    { templateId: 'proportion', conditions: ['HLENGUA'] },
    { templateId: 'distribution', variable: 'ESCOLARIDAD' },
    { templateId: 'weighted_mean', measure: 'EDAD' },
  ])('a third breakdown keeps the figures of the other two in its «Todos» ($templateId)', async (request) => {
    const age = request.measure ? 'HLENGUA' : 'GRUPO_EDAD';
    const [two, three] = await Promise.all([
      run({ ...request, breakdowns: ['SEXO', age] }),
      run({ ...request, breakdowns: ['SEXO', age, 'ACTIVIDAD'] }),
    ]);
    const figures = (rows: ResultRow[]) => rows.map((r) => [r.corte_codigo, r.desagregaciones.SEXO, r.desagregaciones[age], r.num, r.den, r.casos, se(r.ee)].join('|')).sort();
    const parts = three.rows.filter((r) => r.desagregaciones.ACTIVIDAD !== null);
    expect(figures(three.rows.filter((r) => r.desagregaciones.ACTIVIDAD === null))).toEqual(figures(two.rows));
    expect(new Set(parts.map((r) => r.desagregaciones.ACTIVIDAD)).size).toBeGreaterThan(1);
    const sum = (rows: ResultRow[]) => rows.reduce((n, r) => n + r.num!, 0);
    expect(sum(parts)).toBeCloseTo(sum(two.rows), 6);
  });

  it.each([
    [['SEXO', 'GRUPO_EDAD', 'ACTIVIDAD', 'ESCOLARIDAD'], 'template_too_many_breakdowns'],
    [['EDAD'], 'template_breakdown_unavailable'],
    [['HLENGUA'], 'template_variable_in_two_roles'],
    [['CVE_MUN'], 'template_breakdown_unavailable'],
  ])('rejects %j with %s', async (breakdowns, code) => {
    await expect(run({ templateId: 'proportion', conditions: ['HLENGUA'], breakdowns })).rejects.toMatchObject({ response: { code } });
  });

  it('rejects more cells than the limit before running anything', async () => {
    const many = { ...metadata, columns: metadata.columns.map((c) =>
      ['SEXO', 'ACTIVIDAD', 'GRUPO_EDAD'].includes(c.name) ? { ...c, categories: Array.from({ length: 30 }, (_, i) => ({ code: `${i}`, label: `${i}` })) } : c) };
    await expect(
      runTemplate({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN', breakdowns: ['SEXO', 'ACTIVIDAD', 'GRUPO_EDAD'] }, many, () => {
        throw new Error('must not run');
      }),
    ).rejects.toMatchObject({ response: { code: 'template_too_many_cells' } });
  });
});

describe('figures of low precision', () => {
  const FIGURES = [
    ['precision', ['proporcion', 'ee', 'cv', 'li', 'ls']],
    ['precision_total', ['proporcion_total', 'ee_total', 'cv_total', 'li_total', 'ls_total']],
    ['precision_num', ['num', 'ee_num', 'cv_num', 'li_num', 'ls_num']],
  ] as const;

  it.each<TemplateRequest>([
    { templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN', breakdowns: ['SEXO'] },
    { templateId: 'distribution', variable: 'ESCOLARIDAD', group: 'CVE_MUN' },
  ])('$templateId: omitting empties each low figure by itself and nothing else', async (request) => {
    const marked = await run(request);
    const omitted = await run({ ...request, lowPrecision: 'omit' });
    const expectedRows = marked.rows.map((r) => {
      const row: Record<string, unknown> = { ...r };
      for (const [precision, columns] of FIGURES) if (r[precision] === 'baja') for (const c of columns) row[c] = null;
      return row;
    });
    // Two runs of DuckDB can differ in the last digits of a sum.
    const rounded = (rows: object[]) =>
      rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? Number(v.toPrecision(9)) : v])));
    expect(rounded(omitted.rows)).toEqual(rounded(expectedRows));
    const low = marked.rows.filter((r) => r.precision === 'baja').length;
    expect(low).toBeGreaterThan(1);
    // A share can be kept where its count is omitted.
    expect(omitted.rows.some((r) => r.num === null && r.proporcion !== null)).toBe(true);
    expect(omitted.warnings.map((w) => w.code)).not.toContain('low_precision');
    expect(omitted.warnings.find((w) => w.code === 'low_precision_omitted' && w.base !== 'total')?.message).toBe(
      `Se omitieron ${low} cifras de precisión baja; la tabla indica cuáles y por qué.`,
    );
    expect([marked.inputs.lowPrecision, omitted.inputs.lowPrecision]).toEqual(['mark', 'omit']);
  });

  it('an omitted mean takes its sum with it, which would give it back', async () => {
    const view = "SELECT 'a' AS CVE_MUN, 10 AS EDAD, 1 AS FACTOR, 'e' AS ESTRATO, 'u' || range AS UPM FROM range(5)";
    const columns = metadata.columns.filter((c) => ['CVE_MUN', 'EDAD', 'FACTOR', 'ESTRATO', 'UPM'].includes(c.name));
    const small = { ...metadata, columns, fileColumns: columns.map((c) => c.name) };
    const { rows } = await runSynthetic(view, { templateId: 'weighted_mean', measure: 'EDAD', lowPrecision: 'omit' }, small);
    expect(rows[0]).toMatchObject({ num: null, promedio: null, precision: 'baja', den: 5, casos: 5 });
  });
});

describe('what the page starts with', () => {
  it.each<[TemplateRequest, 'catalog' | 'value']>([
    [{ templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN' }, 'catalog'],
    [{ templateId: 'proportion', conditions: ['HLENGUA'], group: 'SEXO' }, 'value'],
    [{ templateId: 'distribution', variable: 'ESCOLARIDAD' }, 'catalog'],
    [{ templateId: 'distribution', variable: 'SEXO' }, 'value'],
    [{ templateId: 'proportion', conditions: ['HLENGUA'], breakdowns: ['ESCOLARIDAD'] }, 'catalog'],
  ])('bars of %o start in order: %s', async (request, order) => {
    expect((await run(request)).charts.order).toBe(order);
  });

  it('the breakdown two charts compare side by side: its two valid categories, in catalog order', async () => {
    const base: TemplateRequest = { templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN' };
    const { charts } = await run({ ...base, breakdowns: ['ESCOLARIDAD', 'SEXO'] });
    expect(charts.pair?.column).toBe('SEXO');
    expect(charts.pair?.codes).toEqual(metadata.columns.find((c) => c.name === 'SEXO')!.categories!.map((c) => c.code).slice(0, 2));
    expect(charts.views.mancuernas).toEqual(['own', 'total', 'both']);
    expect((await run({ ...base, breakdowns: ['ESCOLARIDAD'] })).charts.pair).toBeNull();
  });

  it('a map only by state, and in the editions with the borders of their states', async () => {
    const view = "SELECT '0' || (range % 2 + 1) AS CVE_MUN, '1' AS HLENGUA, 1 AS FACTOR, 'e' AS ESTRATO, 'u' || range AS UPM FROM range(200)";
    const offered = async (geoLevel: string, edition: number | null, request: Partial<TemplateRequest>) => {
      const columns = metadata.columns
        .filter((c) => ['CVE_MUN', 'HLENGUA', 'FACTOR', 'ESTRATO', 'UPM'].includes(c.name))
        .map((c) => (c.name === 'CVE_MUN' ? { ...c, geoLevel } : c));
      const states = { ...metadata, edition, columns, fileColumns: columns.map((c) => c.name) };
      return (await runSynthetic(view, { templateId: 'proportion', ...request }, states)).charts.compatible.includes('coropleta');
    };
    const grouped = { conditions: ['HLENGUA'], group: 'CVE_MUN' };
    expect(await offered('entidad', 2020, grouped)).toBe(true);
    expect(await offered('entidad', 2010, { templateId: 'distribution', variable: 'CVE_MUN' })).toBe(true);
    expect(await offered('entidad', 2000, grouped)).toBe(false);
    expect(await offered('entidad', null, grouped)).toBe(false);
    expect(await offered('municipio', 2020, grouped)).toBe(false);
  });

  it('a condition can be written with every variable of answers or numbers, without its missing codes', () => {
    const conditions = listTemplates(metadata)[0].inputs.find((i) => i.name === 'conditions')!;
    const roles = new Set(conditions.variables!.map((v) => v.role));
    expect([...roles].every((r) => ['dichotomous', 'category', 'ordinal', 'measure'].includes(r))).toBe(true);
    const age = conditions.variables!.find((v) => v.column === 'EDAD')!;
    expect(age).toMatchObject({ role: 'measure', categories: [], hasMissingCodes: true });
    const schooling = conditions.variables!.find((v) => v.column === 'ESCOLARIDAD')!;
    const missing = metadata.columns.find((c) => c.name === 'ESCOLARIDAD')!.missingCodes!;
    expect(schooling.categories.length).toBeGreaterThan(1);
    expect(schooling.categories.some((c) => missing.includes(c.code))).toBe(false);
    expect(conditions.variables!.some((v) => metadata.columns.find((c) => c.name === v.column)!.cutFrom)).toBe(false);
  });
});

describe('template choices', () => {
  it('offers each input only the variables with a role it accepts', () => {
    const [proportion, distribution, mean] = listTemplates(metadata);
    expect(proportion.inputs[0].options.map((o) => o.column)).toEqual(['HLENGUA', 'PERETN', 'AMBITO']);
    expect(mean.inputs[0].options.map((o) => o.column)).toEqual(['EDAD']);
    expect(distribution.compatible).toBe(true);
    expect(listTemplates(null).every((t) => !t.compatible && t.reason?.code === 'template_no_metadata')).toBe(true);
  });

  it.each([
    [{ templateId: 'nope' }, 'template_not_found'],
    [{ templateId: 'proportion', conditions: [] }, 'template_input_count'],
    [{ templateId: 'proportion', conditions: ['EDAD'] }, 'template_input_role_mismatch'],
    [{ templateId: 'proportion', conditions: ['NOPE'] }, 'template_input_unknown'],
    [{ templateId: 'weighted_mean' }, 'template_input_required'],
    [{ templateId: 'proportion', conditions: ['AMBITO'], group: 'AMBITO' }, 'template_variable_in_two_roles'],
  ])('rejects %j with %s', async (request, code) => {
    await expect(run(request as TemplateRequest)).rejects.toMatchObject({ response: { code } });
  });

  it('a sample without an expansion factor cannot be used', async () => {
    const noWeight = { ...metadata, columns: metadata.columns.filter((c) => c.role !== 'weight') };
    await expect(
      runTemplate({ templateId: 'weighted_mean', measure: 'EDAD' }, noWeight, () => Promise.resolve([])),
    ).rejects.toMatchObject({ response: { code: 'template_factor_required' } });
  });
});

describe('the edition of the analysis', () => {
  // The same source as a survey view of two editions: `_dataset` and `_year` tell them apart.
  const two: SourceMetadata = {
    ...source,
    editions: [
      { ...source.editions[0], id: 'e2000', name: 'Muestra 2000', year: 2000 },
      { ...source.editions[0], id: 'e2010', name: "Muestra 2010 'b'", year: 2010, weight: 'FACTOR' },
    ],
    columns: [
      { name: '_dataset', type: 'VARCHAR' },
      { name: '_year', type: 'BIGINT' },
      { name: '_row', type: 'BIGINT' },
      ...source.columns.map((c) =>
        c.missingCount ? { ...c, missingCount: { e2000: 190, e2010: 12 } } : c,
      ),
    ],
  };

  it('a file of one edition needs no choice and filters nothing', () => {
    expect(metadata).toMatchObject({ edition: 2000, source: 'Censo 2000', rowFilter: null });
    expect(metadata.total).toEqual({ level: 'entidad', code: '01', label: 'Aguascalientes' });
    expect(metadata.editionInfo).toEqual({ id: 'censo2000-ags', name: 'Muestra censal 2000', year: 2000 });
  });

  it('a file of several editions asks for one, and keeps only its rows', () => {
    expect(() => templateMetadata(two)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'template_edition_required',
          params: { editions: [
            { id: 'e2000', name: 'Muestra 2000', year: 2000 },
            { id: 'e2010', name: "Muestra 2010 'b'", year: 2010 },
          ] },
        }),
      }),
    );
    expect(() => templateMetadata(two, 'nope')).toThrow(
      expect.objectContaining({ response: expect.objectContaining({ code: 'template_edition_unknown' }) }),
    );
    const later = templateMetadata(two, 'e2010')!;
    expect(later.rowFilter).toBe(`"_dataset" = 'Muestra 2010 ''b''' AND "_year" = 2010`);
    expect(later.edition).toBe(2010);
    expect(later.columns.find((c) => c.name === 'EDAD')?.missingCount).toBe(12);
    // Listing the templates takes the first edition instead of asking.
    expect(templateMetadata(two, null, { pickFirst: true })?.edition).toBe(2000);
    expect(later.columns.some((c) => c.name.startsWith('_'))).toBe(false);
  });

  it('a variable only another edition has is listed apart, and cannot be asked for', async () => {
    const without = { ...two, editions: [two.editions[0], { ...two.editions[1], absentColumns: ['HLENGUA', 'EDAD'] }] };
    const input = (edition: string, template: number, name: string) =>
      listTemplates(templateMetadata(without, edition))[template].inputs.find((i) => i.name === name)!;
    const all = input('e2000', 0, 'conditions');
    const some = input('e2010', 0, 'conditions');
    expect(all.notInEdition).toEqual([]);
    expect(some.notInEdition.map((o) => o.column)).toEqual(['HLENGUA']);
    expect(some.options.map((o) => o.column)).toEqual(all.options.map((o) => o.column).filter((c) => c !== 'HLENGUA'));
    expect(some.variables!.map((v) => v.column)).not.toContain('EDAD');
    expect(input('e2010', 2, 'measure').notInEdition.map((o) => o.column)).toEqual(['EDAD']);

    const request: TemplateRequest = { templateId: 'proportion', conditions: ['HLENGUA'] };
    await expect(
      runTemplate(request, templateMetadata(without, 'e2010'), () => Promise.resolve([])),
    ).rejects.toMatchObject({ response: { code: 'template_input_unknown' } });
  });

  it('the factor is the edition\'s, and no metadata or no design is no template', () => {
    const otherFactor = templateMetadata({ ...two, editions: [two.editions[0], { ...two.editions[1], weight: 'UPM' }] }, 'e2010')!;
    expect(otherFactor.columns.filter((c) => c.role === 'weight').map((c) => c.name)).toEqual(['UPM']);
    expect(templateMetadata(null)).toBeNull();
    expect(templateMetadata({ ...source, design: null, editions: [{ ...source.editions[0], design: null }] })).toBeNull();
  });

  it('the strata of certainty are the edition\'s, and reach the standard error', async () => {
    const declared = (codes: string[], column = 'CVE_MUN') =>
      templateMetadata({ ...source, editions: [{ ...source.editions[0], certainty: { column, codes } }] })!;
    expect(declared(['01001']).certainty).toEqual({ column: 'CVE_MUN', codes: ['01001'] });
    expect(declared(['01001'], 'NOT_IN_FILE').certainty).toBeNull();
    expect(metadata.certainty).toBeNull();

    const request: TemplateRequest = { templateId: 'proportion', conditions: ['HLENGUA'], group: 'CVE_MUN' };
    const plain = await run(request);
    const withCapital = await runTemplate(request, declared(['01001']), (q, f) => analysis.runInternalQueries(PARQUET, q, f));
    const row = (rows: ResultRow[], cve: string) => rows.find((r) => r.cve === cve && !r.es_total)!;
    // The municipality enumerated completely has no sampling error; the others barely change
    // (with a declaration, a stratum where every weight is 1 is of certainty too).
    expect(row(plain.rows, '01001').ee).not.toBeNull();
    expect(row(withCapital.rows, '01001')).toMatchObject({ num: row(plain.rows, '01001').num, ee: null, ee_total: null });
    expect(se(row(withCapital.rows, '01002').ee)).toBe(se(row(plain.rows, '01002').ee));
    // The state total loses the variance of the capital's strata.
    const total = (rows: ResultRow[]) => rows.find((r) => r.es_total)!;
    expect(total(withCapital.rows).num).toBe(total(plain.rows).num);
    expect(total(withCapital.rows).ee!).toBeLessThan(total(plain.rows).ee!);
  });

  describe('a universe that depends on another variable (EDAD >= 15)', () => {
    // ESCOLARIDAD of the 2000 sample is asked from 5 years; here only 15 and more count.
    const withRule = (rule: { column: string; min: number } | null) =>
      templateMetadata({
        ...source,
        columns: source.columns.map((c) =>
          c.name === 'ESCOLARIDAD' ? { ...c, universe: 'población de 15 años y más', ...(rule ? { universeRule: rule } : {}) } : c,
        ),
      })!;
    const runWith = (request: TemplateRequest, meta = withRule({ column: 'EDAD', min: 15 })) =>
      runTemplate(request, meta, (q, f) => analysis.runInternalQueries(PARQUET, q, f));
    const adults = async () => {
      // The same 15+ total with a plain proportion: records with a known age of 15 or more.
      const r = await analysis.runInternalQueries(
        PARQUET,
        [`SELECT SUM(CAST(FACTOR AS DOUBLE)) FILTER (WHERE TRY_CAST(EDAD AS DOUBLE) >= 15 AND ESCOLARIDAD IS NOT NULL AND ESCOLARIDAD <> '9') FROM data`],
        null,
      );
      return Number(r[0][0][0]);
    };

    it('a distribution only counts the records inside the rule', async () => {
      const plain = await runWith({ templateId: 'distribution', variable: 'ESCOLARIDAD' }, withRule(null));
      const ruled = await runWith({ templateId: 'distribution', variable: 'ESCOLARIDAD' });
      const den = (rows: ResultRow[]) => rows.find((r) => r.es_total)!.den;
      expect(den(ruled.rows)).toBe(await adults());
      expect(den(ruled.rows)).toBeLessThan(den(plain.rows)!);
      // Every category adds up to the universe.
      const totals = ruled.rows.filter((r) => r.es_total);
      expect(totals.reduce((a, r) => a + r.num!, 0)).toBe(den(ruled.rows));
    });

    it('as a group, the records outside the rule are «no aplica»', async () => {
      const result = await runWith({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'ESCOLARIDAD' });
      const outside = result.rows.find((r) => r.grupo_codigo === '')!;
      expect(outside.grupo).toBe('No aplica (menores de 5 años)');
      const groups = result.rows.filter((r) => !r.es_total);
      // The groups still add up to the whole: nobody is lost, those under 15 move to «no aplica».
      expect(groups.reduce((a, r) => a + (r.den_total ?? 0), 0)).toBe(result.rows.find((r) => r.es_total)!.den_total);
    });

    describe('asked from 5 years and measured from 15', () => {
      const twoRules = templateMetadata({
        ...source,
        columns: source.columns.map((c) =>
          c.name === 'ESCOLARIDAD'
            ? { ...c, universeRule: { column: 'EDAD', min: 5 }, indicatorRule: { column: 'EDAD', min: 15 } }
            : c,
        ),
      })!;
      const FIGURES = ['cve', 'corte_codigo', 'grupo_codigo', 'desagregaciones', 'num', 'den', 'den_total', 'ee', 'casos'] as const;
      // DuckDB adds in parallel: the last digits of an error change from one run to the next.
      const figures = (rows: ResultRow[]) =>
        rows.map((r) => FIGURES.map((f) => (f === 'ee' && r.ee !== null ? r.ee.toFixed(10) : r[f])));

      it.each<[string, TemplateRequest]>([
        ['as the variable', { templateId: 'distribution', variable: 'ESCOLARIDAD', group: 'CVE_MUN' }],
        ['as a condition', { templateId: 'proportion', conditions: [{ variable: 'ESCOLARIDAD', valores: ['2', '3'] }] }],
        ['as the group', { templateId: 'proportion', conditions: ['HLENGUA'], group: 'ESCOLARIDAD' }],
        ['as a breakdown', { templateId: 'proportion', conditions: ['HLENGUA'], breakdowns: ['ESCOLARIDAD'] }],
      ])('%s, the figures are those of the stricter age', async (_, request) => {
        expect(figures((await runWith(request, twoRules)).rows)).toEqual(figures((await runWith(request)).rows));
      });

      it('names the universe of the indicator, not that of the question', async () => {
        const { rows } = await runWith({ templateId: 'distribution', variable: 'ESCOLARIDAD' }, twoRules);
        expect(rows[0].indicador).toBe('Escolaridad, población de 15 años y más');
        const grouped = await runWith({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'ESCOLARIDAD' }, twoRules);
        expect(grouped.rows.find((r) => r.grupo_codigo === '')!.grupo).toBe('No aplica (menores de 15 años o sin dato de edad)');
      });
    });

    it('a rule on a column that is not in the file is an error, not a wider universe', async () => {
      await expect(
        runWith({ templateId: 'distribution', variable: 'ESCOLARIDAD' }, withRule({ column: 'EDAD_X', min: 15 })),
      ).rejects.toMatchObject({ response: { code: 'template_universe_variable_missing' } });
    });
  });

  it('the filter reaches DuckDB: rows outside the edition are not counted', async () => {
    const all = await run({ templateId: 'proportion', conditions: ['HLENGUA'] });
    const men = await runTemplate({ templateId: 'proportion', conditions: ['HLENGUA'] }, { ...metadata, rowFilter: `"SEXO" = '1'` }, (q, f) =>
      analysis.runInternalQueries(PARQUET, q, f),
    );
    const bySex = await run({ templateId: 'proportion', conditions: ['HLENGUA'], group: 'SEXO' });
    expect(all.rows[0].den_total).toBe(940778);
    expect(men.rows[0].den_total).toBe(bySex.rows.find((r) => r.grupo_codigo === '1')!.den_total);
    expect(men.rows[0].den_total).toBeLessThan(940778);
  });
});
