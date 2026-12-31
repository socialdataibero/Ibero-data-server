import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import type { ConditionRange } from './conditions.js';
import { templateMetadata } from './template-metadata.js';
import { runTemplate, type ResultRow, type TemplateRequest } from './template-run.js';

/**
 * The synthetic cases of the second round of templates (`plantillas_pt2`), one folder each in
 * `test/fixtures/templates/`: the input as the harmonizer exports it, its source metadata and the
 * expected figures of the contract, computed apart from this code. Do not edit the files: when a
 * figure differs, the code (or the case, with its authors) is what has to change.
 *
 * What the platform does not do yet is listed with its ticket number:
 * - `it.fails`: it can be compared today and differs. When the ticket is done the test turns red;
 *   change it to `it`.
 * - `it.todo`: there is nothing to compare yet.
 */
type Expected = Record<string, string>;
/** The columns of a result that come from its estimate; an expected file has those of its template. */
const NUMBERS = [
  'num', 'den', 'den_total', 'ee', 'ee_total', 'ee_num', 'casos', 'casos_total', 'casos_num',
  'proporcion', 'promedio', 'cv', 'li', 'ls', 'proporcion_total', 'cv_total', 'li_total', 'ls_total',
  'cv_num', 'li_num', 'ls_num',
] as const;
const TEXTS = ['precision', 'motivo', 'precision_total', 'motivo_total', 'precision_num', 'motivo_num'] as const;

const fixture = (path: string) =>
  fileURLToPath(new URL(`../../../test/fixtures/templates/${path}`, import.meta.url));
const analysis = new AnalysisService({ threads: '2' });

function metadataOf(name: string, edition: string | null = null) {
  const source = parseSourceMetadata(JSON.parse(readFileSync(fixture(`${name}/metadatos.json`), 'utf8')));
  return source && templateMetadata(source, edition, { pickFirst: true });
}

function expectedRows(path: string, keep: (row: Expected) => boolean = () => true): Expected[] {
  const rows = (parse(readFileSync(fixture(path), 'utf8'), { columns: true }) as Expected[]).filter(keep);
  // A filter that matches nothing would make every comparison pass.
  expect(rows.length).toBeGreaterThan(0);
  return rows;
}

async function run(name: string, request: TemplateRequest): Promise<ResultRow[]> {
  const metadata = metadataOf(name, request.edition)!;
  const result = await runTemplate(request, metadata, (queries, filter) =>
    analysis.runInternalQueries(fixture(`${name}/entrada.parquet`), queries, filter),
  );
  return result.rows;
}

/** Rows by place (and category): the same ones on both sides, equal in every column of the file. */
function expectSame(rows: ResultRow[], expected: Expected[]) {
  const numbers = NUMBERS.filter((f) => expected[0][f] !== undefined);
  const texts = TEXTS.filter((f) => expected[0][f] !== undefined);
  expect(numbers.length).toBeGreaterThanOrEqual(8);
  expect(texts.length).toBeGreaterThanOrEqual(2);
  const actual = rows.map((r) => [
    `${r.es_total ? '00' : r.cve}|${expected[0].corte_codigo === undefined ? '' : r.corte_codigo}`,
    {
      // The expected files are rounded to 8 decimals or more.
      ...Object.fromEntries(numbers.map((f) => [f, r[f] === null ? null : expect.closeTo(r[f], 6)])),
      ...Object.fromEntries(texts.map((f) => [f, r[f]])),
    },
  ]);
  const wanted = expected.map((r) => [
    `${r.cve}|${r.corte_codigo ?? ''}`,
    {
      ...Object.fromEntries(numbers.map((f) => [f, r[f] === '' ? null : Number(r[f])])),
      ...Object.fromEntries(texts.map((f) => [f, r[f]])),
    },
  ]);
  expect(wanted.map(([key]) => key).sort()).toEqual(actual.map(([key]) => key).sort());
  expect(Object.fromEntries(wanted)).toEqual(Object.fromEntries(actual));
}

describe('second-round fixtures', () => {
  it.each([
    'proporcion_v3', 'distribucion_v2', 'promedio_ponderado_v2', 'primeros_n_v2', 'razon',
    'combinaciones', 'brecha', 'embudo', 'cuantiles', 'por_edicion',
  ])('reads the source metadata of %s', (name) => {
    expect(metadataOf(name)).toMatchObject({ columns: expect.any(Array) });
  });

  describe.each([
    ['excluir', 'exclude'],
    ['incluir', 'include'],
  ] as const)('missing answers: %s', (escenario, missing) => {
    describe.each([
      ['HLI', 'Habla lengua indígena'],
      ['AUTOADS', 'Se considera indígena'],
    ])('proportion of %s', (condition, criterion) => {
      const load = async () => ({
        rows: await run('proporcion_v3', { templateId: 'proportion', conditions: [condition], group: 'ENT', missing }),
        expected: expectedRows('proporcion_v3/proporcion_v3_esperado.csv',
          (r) => r.escenario === escenario && r.criterio.startsWith(criterion)),
      });

      it('every column of the expected file', async () => {
        const { rows, expected } = await load();
        expectSame(rows, expected);
      });
    });

    it('proportion of 60 years and more, a range of EDAD: every column of the expected file', async () => {
      const conditions = [{ variable: 'EDAD', rangos: [[60, null]] as ConditionRange[] }];
      expectSame(
        await run('proporcion_v3', { templateId: 'proportion', conditions, group: 'ENT', missing }),
        expectedRows('proporcion_v3/proporcion_v3_esperado.csv',
          (r) => r.escenario === escenario && r.criterio.startsWith('De 60 años y más')),
      );
    });

    describe('distribution of HLI', () => {
      const load = async () => ({
        rows: await run('distribucion_v2', { templateId: 'distribution', variable: 'HLI', group: 'ENT', missing }),
        expected: expectedRows('distribucion_v2/distribucion_v2_esperado.csv', (r) => r.escenario === escenario),
      });

      it('every column of the expected file', async () => {
        const { rows, expected } = await load();
        expectSame(rows, expected);
      });
    });
  });

  // The nine ratios of the case with their criteria: its 144 rows, every column.
  it.each(['excluir', 'incluir'])('ratios, missing answers: %s', async (scenario) => {
    const COLUMNS = ['num', 'den', 'razon', 'ee', 'cv', 'li', 'ls', 'casos'] as const;
    const ages = (from: number) => ({
      ratioName: `Personas de ${from} años y más por cada 100 de 15 a 64`,
      numerator: [{ variable: 'edad', rangos: [[from, null]] as ConditionRange[] }],
      denominator: [{ variable: 'edad', rangos: [[15, 64]] as ConditionRange[] }],
    });
    const runs: Partial<TemplateRequest>[] = [
      ...([null, 'lengua', 'autoadscripcion', 'habla_y_se_considera'] as const).map((criterion) => ({
        preset: 'relacion_hombres_mujeres', criterion,
      })),
      ...([null, 'lengua'] as const).flatMap((criterion) => [
        { preset: 'razon_dependencia_total', criterion, breakdowns: ['sexo'] },
        { preset: 'indice_envejecimiento', criterion },
      ]),
      ...['razon_dependencia_infantil', 'razon_dependencia_vejez', 'monolinguismo', 'hablantes_por_cada_100_que_se_consideran']
        .map((preset) => ({ preset })),
      ages(80),
      ages(100),
    ];
    const expected = expectedRows('razon/razon_esperado.csv', (r) => r.escenario === scenario);
    // Without a criterion the file names the population its own way.
    const population = (criterio: string) => (criterio.endsWith(', población de 3 años y más') && !criterio.startsWith('Hablantes') ? criterio : '');
    const key = (r: { indicador: string; cve: string }, criterio: string, sexo: string) =>
      [r.indicador, population(criterio), r.cve, sexo].join('|');
    const wanted = new Map(expected.map((r) => [key(r as never, r.criterio, r.sexo), r]));
    expect(wanted.size).toBe(72);

    const rows = (await Promise.all(runs.map((r) =>
      run('razon', { templateId: 'ratio', group: 'entidad', missing: scenario === 'incluir' ? 'include' : 'exclude', ...r })))).flat();
    const sex = { hombre: 'Hombre', mujer: 'Mujer' } as Record<string, string>;
    const actual = rows.map((r) => [key(r, r.criterio!, sex[r.desagregaciones.sexo ?? ''] ?? 'Todos'), r] as const);
    expect(actual.map(([k]) => k).sort()).toEqual([...wanted.keys()].sort());
    for (const [k, r] of actual) {
      const e = wanted.get(k)!;
      expect([k, r.precision, r.motivo]).toEqual([k, e.precision, e.motivo]);
      for (const c of COLUMNS) {
        if (e[c] === '' || r[c] === null) expect([k, c, r[c]]).toEqual([k, c, e[c] === '' ? null : Number(e[c])]);
        // The file has 6 decimals and the contract allows 1e-6.
        else expect(Math.abs(r[c] - Number(e[c])), `${k} ${c}`).toBeLessThanOrEqual(1.000001e-6);
      }
    }
  });

  // The three sets of conditions of the case: its 240 rows, every column.
  it.each([
    ['excluir', 'exclude', 104],
    ['incluir', 'include', 136],
  ] as const)('combinations, missing answers: %s', async (scenario, missing, size) => {
    const expected = expectedRows('combinaciones/combinaciones_esperado.csv', (r) => r.escenario === scenario);
    expect(expected).toHaveLength(size);
    for (const preset of ['lengua_autoadscripcion', 'indigena_afro', 'hablantes_autoadscripcion_afro']) {
      const rows = await run('combinaciones', { templateId: 'combinations', preset, group: 'ENT', missing });
      const wanted = expected.filter((r) => r.combinaciones === rows[0].indicador);
      expectSame(rows, wanted.map((r) => ({ ...r, corte_codigo: r.combinacion_codigo })));
      const names = (list: [string, string, string][]) => [...new Set(list.map((r) => r.join('|')))].sort();
      expect(names(rows.map((r) => [r.fila!, r.corte_codigo!, r.corte!])))
        .toEqual(names(wanted.map((r) => [r.fila, r.combinacion_codigo, r.combinacion])));
    }
  });

  // The four runs of the case: its 101 rows, every column.
  it.each([
    ['excluir', 'exclude', 59],
    ['incluir', 'include', 42],
  ] as const)('gaps, missing answers: %s', async (scenario, missing, size) => {
    const expected = expectedRows('brecha/brecha_esperado.csv', (r) => r.escenario === scenario);
    expect(expected).toHaveLength(size);
    const runs: Record<string, Partial<TemplateRequest>> = {
      analfabetismo_lengua: { preset: 'analfabetismo_lengua', breakdowns: ['SEXO'] },
      analfabetismo_hablantes_sexo: { preset: 'analfabetismo_hablantes_sexo' },
      hablantes_entidad: { preset: 'hablantes_entidad', breakdowns: ['SEXO'] },
      ...(missing === 'exclude'
        ? { edad_promedio_lengua: { measure: 'EDAD', compare: { variable: 'HLI', a: '1', b: '3' }, breakdowns: ['SEXO'] } }
        : {}),
    };
    const SIDE = ['num', 'den', 'ee', 'casos', 'cifra', 'cv', 'precision', 'motivo'] as const;
    const DIFFERENCE = [
      'diferencia', 'ee_diferencia', 'li_diferencia', 'ls_diferencia', 'cabe_en_margen',
      'cociente', 'ee_log_cociente', 'li_cociente', 'ls_cociente', 'estado', 'motivo',
    ] as const;
    const sex: Record<string, string> = { 1: 'Hombre', 3: 'Mujer' };
    const flat = (r: ResultRow) => {
      const g = r.brecha!;
      return {
        compara_a: g.a.nombre,
        compara_b: g.b.nombre,
        ...Object.fromEntries((['a', 'b'] as const).flatMap((s) => SIDE.map((c) => [`${c}_${s}`, g[s][c]]))),
        ...Object.fromEntries(DIFFERENCE.map((c) => [c, g[c]])),
      };
    };
    let compared = 0;
    for (const [id, request] of Object.entries(runs)) {
      const rows = await run('brecha', { templateId: 'gap', group: 'ENT', missing, ...request });
      const wanted = new Map(expected.filter((r) => r.brecha === id).map((r) => [`${r.cve}|${r.sexo}`, r]));
      const actual = rows.map((r) => [`${r.es_total ? '00' : r.cve}|${sex[r.desagregaciones.SEXO ?? ''] ?? 'Todos'}`, flat(r)] as const);
      expect(actual.map(([k]) => k).sort()).toEqual([...wanted.keys()].sort());
      for (const [k, cells] of actual) {
        const e = wanted.get(k)!;
        for (const [c, value] of Object.entries(cells)) {
          if (typeof value === 'number' && e[c] !== '') {
            // The contract allows 1e-6, relative over 1.
            expect(Math.abs(value - Number(e[c])), `${id} ${k} ${c}`).toBeLessThanOrEqual(1.000001e-6 * Math.max(1, Math.abs(value)));
          } else {
            expect([id, k, c, value === null ? '' : String(value)]).toEqual([id, k, c, e[c]]);
          }
        }
      }
      compared += rows.length;
    }
    expect(compared).toBe(size);
  });

  it('weighted mean of EDAD: every column of the expected file', async () => {
    const rows = await run('promedio_ponderado_v2', { templateId: 'weighted_mean', measure: 'EDAD', group: 'ENT' });
    expectSame(rows, expectedRows('promedio_ponderado_v2/promedio_ponderado_v2_esperado.csv'));
  });

  describe.each(['2010', '2020'])('proportion of HLI in the %s edition of a file with three', (year) => {
    const load = async () => ({
      rows: await run('por_edicion', { templateId: 'proportion', conditions: ['HLI'], group: 'ENT', edition: `censo${year}` }),
      expected: expectedRows('por_edicion/por_edicion_proporcion_esperado.csv',
        (r) => r.escenario === 'dos_ediciones' && r.variable === 'HLI' && r.edicion === year)
        // This file says «en el denominador» of a count; the contract and the other files, «en el conteo».
        .map((r) => ({ ...r, motivo_num: r.motivo_num.replace('en el denominador', 'en el conteo') })),
    });

    it('every column of the expected file', async () => {
      const { rows, expected } = await load();
      expectSame(rows, expected);
    });
  });

  describe('pending', () => {
    it.todo('ticket 8: primeros_n_v2');
    it.todo('ticket 10: embudo');
    it.todo('ticket 13: cuantiles');
    it.todo('tickets 6, 18 and 19: por_edicion, with the age of each edition and the changes');
  });
});
