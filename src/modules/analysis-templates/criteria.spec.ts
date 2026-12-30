import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { ratioEstimatesSql, readRatioEstimates } from '../analysis/standard-error.js';
import { parseSourceMetadata, type SourceMetadata } from '../harmonizer/source-metadata.js';
import { conditionMetSql, estimateBaseSql, resolveCondition } from './conditions.js';
import { availableCriteria } from './criteria.js';
import { columnOf, templateMetadata } from './template-metadata.js';
import { planTemplate } from './template-run.js';

const fixture = (path: string) => fileURLToPath(new URL(`../../../test/fixtures/templates/${path}`, import.meta.url));
const sourceOf = (name: string): SourceMetadata =>
  parseSourceMetadata(JSON.parse(readFileSync(fixture(`${name}/metadatos.json`), 'utf8')))!;
const criteriaOf = (source: SourceMetadata, edition?: string) =>
  availableCriteria(templateMetadata(source, edition, { pickFirst: true })!);
const sources = (source: SourceMetadata, edition?: string) =>
  Object.fromEntries(criteriaOf(source, edition).map((c) => [c.id, c.sources]));
const analysis = new AnalysisService({ threads: '2' });

/** `source` with the columns changed by name; `null` takes a property away. */
function withColumns(source: SourceMetadata, changes: Record<string, Record<string, unknown>>): SourceMetadata {
  return parseSourceMetadata({
    ...source,
    columns: source.columns.map((c) =>
      Object.fromEntries(Object.entries({ ...c, ...changes[c.name] }).filter(([, value]) => value !== null))),
  })!;
}

describe('which criteria an edition offers', () => {
  it.each(['brecha', 'embudo', 'combinaciones'])('%s: found by concept, whatever the names', (name) => {
    expect(sources(sourceOf(name))).toEqual({
      lengua: ['HLI'],
      autoadscripcion: ['AUTOADS'],
      habla_y_se_considera: ['HLI', 'AUTOADS'],
    });
  });

  it('only those whose variables are there, as yes/no', () => {
    expect(sources(sourceOf('cuantiles'))).toEqual({ lengua: ['HLI'] });
    // There the language is a category, without a "yes".
    expect(sources(sourceOf('distribucion_v2'))).toEqual({});
  });

  it('without concepts, by the name of the concept; a declared one wins', () => {
    const none = { concept: null };
    const old = withColumns(sourceOf('razon'), { habla_lengua_indigena: none, pertenencia_indigena: none });
    expect(sources(old)).toEqual(sources(sourceOf('razon')));
    // The name says nothing once the column has another concept.
    expect(sources(withColumns(old, { habla_lengua_indigena: { concept: 'habla_espanol' }, habla_espanol: none }))).toEqual({
      autoadscripcion: ['pertenencia_indigena'],
    });
    expect(sources(withColumns(old, { habla_lengua_indigena: none, habla_espanol: { concept: 'habla_lengua_indigena' } }))).toMatchObject({
      lengua: ['habla_espanol'],
    });
  });

  it('a concept two columns share is the column of each edition', () => {
    const three = sourceOf('por_edicion');
    const shared = parseSourceMetadata({
      ...withColumns(three, { SEXO: { role: 'dichotomous', positiveValue: '1', concept: 'pertenencia_indigena' } }),
      editions: three.editions.map((e) => ({
        ...e,
        concepts: { pertenencia_indigena: { censo2010: 'SEXO', censo2020: 'AUTO' }[e.id] ?? null },
      })),
    })!;
    expect(sources(shared, 'censo2010').autoadscripcion).toEqual(['SEXO']);
    expect(sources(shared, 'censo2020').autoadscripcion).toEqual(['AUTO']);
    expect(sources(shared, 'censo1990')).toEqual({ lengua: ['HLI'] });
  });

  it('the universe is the narrowest of its variables', () => {
    const universes = (source: SourceMetadata) => criteriaOf(source).map((c) => c.column.universe);
    expect(universes(sourceOf('brecha'))).toEqual([
      'población de 3 años y más', 'toda la población', 'población de 3 años y más',
    ]);
    const older = { universe: 'población de 5 años y más', universeRule: { column: 'EDAD', min: 5 } };
    expect(universes(withColumns(sourceOf('brecha'), { AUTOADS: older }))[2]).toBe('población de 5 años y más');
    // Without a rule nothing says which is narrower.
    expect(universes(withColumns(sourceOf('brecha'), { AUTOADS: { universe: 'población en viviendas' } }))[2])
      .toBe('población de 3 años y más y población en viviendas');
  });
});

describe('the state of each record', () => {
  const metadata = templateMetadata(sourceOf('razon'))!;
  const criteria = availableCriteria(metadata);
  const { design } = planTemplate({ templateId: 'proportion', conditions: ['habla_lengua_indigena'] }, metadata);
  const condition = (variable: string, value: string) =>
    resolveCondition({ variable, valores: [value] }, columnOf(metadata, variable)!);

  it('persons 21, 23, 30 and 32 of the case', async () => {
    const select = criteria.map((c) => c.column.expression).join(', ');
    // From `razon_entrada.csv`; 32 answered everything but has no age.
    const people = `VALUES
      (21, 33, 'no_habla', 'no_especificado'), (23, 35, 'habla', 'no_especificado'),
      (30, 22, 'no_especificado', 'si'), (32, NULL, 'habla', 'si'), (99, 40, NULL, 'no')`;
    const [rows] = await analysis.runInternalQueries(
      fixture('razon/entrada.parquet'),
      [`SELECT id, ${select} FROM (${people}) AS t(id, edad, habla_lengua_indigena, pertenencia_indigena) ORDER BY id`],
      null,
    );
    // Language, self-identification, both.
    expect(rows).toEqual([
      [21, 'no', 'no_especificado', 'no'],
      [23, 'si', 'no_especificado', 'no_especificado'],
      [30, 'no_especificado', 'si', 'no_especificado'],
      [32, null, null, null],
      // One question was not asked: outside the universe, although the other is a "no".
      [99, null, 'no', null],
    ]);
  });

  // The figures of the ratio before its template (ticket 9): the criterion is one more variable.
  it.each(['excluir', 'incluir'])('men per 100 women of each criterion, missing answers: %s', async (scenario) => {
    const expected = parse(readFileSync(fixture('razon/razon_esperado.csv'), 'utf8'), { columns: true }) as Record<string, string>[];
    for (const { label, column } of criteria) {
      const meets = resolveCondition(column.name, column);
      const [men, women] = [condition('sexo', 'hombre'), condition('sexo', 'mujer')];
      const base = estimateBaseSql([column, men.column], scenario === 'incluir');
      const part = (sex: typeof men) => [base, conditionMetSql(meets), conditionMetSql(sex)].join(' AND ');
      const query = { ...design, source: 'data', y: part(men), x: part(women), cases: part(women), keys: ['"entidad"'] };
      const [rows] = await analysis.runInternalQueries(fixture('razon/entrada.parquet'), [ratioEstimatesSql(query)], null);
      const actual = readRatioEstimates(query, rows);
      const wanted = expected.filter((r) =>
        r.escenario === scenario && r.indicador === 'Relación hombres-mujeres' && r.criterio === `${label}, ${column.universe}`);
      expect(wanted).toHaveLength(4);
      for (const row of wanted.filter((r) => r.cve !== '00')) {
        const found = actual.find((a) => a.keys[0] === row.cve)!;
        expect([found.y, found.x, found.cases]).toEqual([row.num, row.den, row.casos].map(Number));
        if (row.ee !== '') expect(found.se! * 100).toBeCloseTo(Number(row.ee), 5);
      }
    }
  });
});
