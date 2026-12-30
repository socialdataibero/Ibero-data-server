import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import { listTemplates } from './template-catalog.js';
import { templateMetadata, type VariableMetadata, type VariableMetadataColumn } from './template-metadata.js';
import { planTemplate, runTemplate, type TemplateRequest } from './template-run.js';

const fixture = (path: string) => fileURLToPath(new URL(`../../../test/fixtures/templates/${path}`, import.meta.url));
const metadataOf = (name: string) =>
  templateMetadata(parseSourceMetadata(JSON.parse(readFileSync(fixture(`${name}/metadatos.json`), 'utf8')))!)!;
const metadata = metadataOf('razon');
const analysis = new AnalysisService({ threads: '2' });

/** `metadata` with some columns changed; `null` takes the column away. */
function changed(changes: Record<string, Partial<VariableMetadataColumn> | null>): VariableMetadata {
  const columns = metadata.columns.flatMap((c) => (changes[c.name] === null ? [] : [{ ...c, ...changes[c.name] }]));
  const concepts = Object.fromEntries(
    Object.entries(metadata.concepts).filter(([, name]) => columns.some((c) => c.name === name)));
  return { ...metadata, columns, concepts };
}

const run = (request: Partial<TemplateRequest>, over = metadata, source = 'data') =>
  runTemplate({ templateId: 'ratio', ...request }, over, (queries, filter) =>
    analysis.runInternalQueries(
      fixture('razon/entrada.parquet'),
      queries.map((sql) => sql.replaceAll(/\bFROM data\b/g, `FROM ${source}`)),
      filter,
    ));
const presets = (over: VariableMetadata) => listTemplates(over).find((t) => t.id === 'ratio')!.presets!;
const codeOf = (request: Partial<TemplateRequest>, over = metadata) => {
  try {
    planTemplate({ templateId: 'ratio', ...request }, over);
    return null;
  } catch (err) {
    return (err as { response: { code: string } }).response.code;
  }
};
const age = (from: number | null, to: number | null, etiqueta?: string) =>
  ({ variable: 'edad', rangos: [[from, to]] as [number | null, number | null][], ...(etiqueta ? { etiqueta } : {}) });

describe('the ratios with a name an edition offers', () => {
  it('all seven, with the criterion they start with', () => {
    expect(presets(metadata).map((p) => [p.id, p.takesCriterion, p.criterion])).toEqual([
      ['relacion_hombres_mujeres', true, 'lengua'],
      ['razon_dependencia_total', true, 'lengua'],
      ['razon_dependencia_infantil', true, 'lengua'],
      ['razon_dependencia_vejez', true, 'lengua'],
      ['indice_envejecimiento', true, 'lengua'],
      ['monolinguismo', false, null],
      ['hablantes_por_cada_100_que_se_consideran', false, null],
    ]);
  });

  it('men and women by their label, whatever their codes', () => {
    const sexo = { categories: [{ code: '1', label: ' HOMBRE ' }, { code: '3', label: 'Mujeres' }, { code: '9', label: 'No especificado' }], missingCodes: ['9'] };
    expect(presets(changed({ sexo }))[0]).toMatchObject({
      numerator: [{ variable: 'sexo', valores: ['1'], etiqueta: 'hombres' }],
      denominator: [{ variable: 'sexo', valores: ['3'], etiqueta: 'mujeres' }],
    });
    // Nothing says which is which.
    const unnamed = { categories: [{ code: '1', label: '1' }, { code: '3', label: '3' }] };
    expect(presets(changed({ sexo: unnamed })).map((p) => p.id)).not.toContain('relacion_hombres_mujeres');
  });

  it('only those whose variables are there, and no criterion the edition lacks', () => {
    expect(presets(changed({ habla_espanol: null })).map((p) => p.id)).not.toContain('monolinguismo');
    const ages = presets(changed({ habla_lengua_indigena: null, pertenencia_indigena: null, sexo: null }));
    expect(ages.map((p) => p.id)).toEqual([
      'razon_dependencia_total', 'razon_dependencia_infantil', 'razon_dependencia_vejez', 'indice_envejecimiento',
    ]);
    expect(ages.every((p) => p.takesCriterion && p.criterion === null)).toBe(true);
    expect(ages[1].numerator).toEqual([{ variable: 'edad', rangos: [[0, 14]], etiqueta: 'personas de 0 a 14 años' }]);
  });
});

describe('what a ratio does not take', () => {
  const own = { numerator: [age(80, null)], denominator: [age(15, 64)] };
  it.each<[string, Partial<TemplateRequest>]>([
    ['template_input_count', {}],
    ['template_input_count', { numerator: own.numerator }],
    ['template_ratio_preset_and_parts', { preset: 'monolinguismo', ...own }],
    ['template_ratio_preset_unavailable', { preset: 'otra' }],
    ['template_criterion_not_allowed', { preset: 'monolinguismo', criterion: 'lengua' }],
    ['template_variable_in_two_roles', { ...own, breakdowns: ['habla_lengua_indigena'], criterion: 'lengua' }],
    ['template_variable_in_two_roles', { preset: 'relacion_hombres_mujeres', group: 'sexo' }],
    ['template_variable_in_two_roles', { preset: 'relacion_hombres_mujeres', breakdowns: ['sexo'] }],
    ['template_condition_kind', { ...own, denominator: [{ variable: 'edad', valores: ['15'] }] }],
  ])('%s', (code, request) => {
    expect(codeOf(request)).toBe(code);
  });

  it('a criterion the edition cannot compute', () => {
    expect(codeOf({ ...own, criterion: 'autoadscripcion' }, changed({ pertenencia_indigena: null }))).toBe('template_criterion_unavailable');
  });
});

describe('what the answer says', () => {
  it('the children of a criterion start at the age of its question', async () => {
    const result = await run({ preset: 'razon_dependencia_total', criterion: 'lengua' });
    expect(result.texts).toMatchObject({
      title: 'Razón de dependencia',
      subtitle: 'Habla lengua indígena, población de 3 años y más',
      question: '¿Cuántas personas de 3 a 14 años y de 65 años y más hay por cada 100 personas de 15 a 64 años?',
      reading: '{razon} personas en edad de dependencia por cada 100 en edad productiva',
      missing: null,
    });
    expect(result.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['common_universe', 'children_start_age', 'missing_no_effect']));
    expect(result.warnings.find((w) => w.code === 'children_start_age')!.message).toContain('de 3 a 14 años');

    const everyone = await run({ preset: 'razon_dependencia_total' });
    expect(everyone.texts).toMatchObject({ subtitle: 'Toda la población', question: expect.stringContaining('de 0 a 14 años') });
    expect(everyone.warnings.map((w) => w.code)).not.toContain('children_start_age');
    // Old-age dependency has no children in it.
    const old = await run({ preset: 'razon_dependencia_vejez', criterion: 'lengua' });
    expect(old.warnings.map((w) => w.code)).not.toContain('children_start_age');
  });

  it('per 1000: the figure, its error and its interval, not its coefficient of variation', async () => {
    const [hundred, thousand] = await Promise.all(([100, 1000] as const).map((multiplier) =>
      run({ preset: 'relacion_hombres_mujeres', multiplier })));
    const [a, b] = [hundred.rows[0], thousand.rows[0]];
    for (const c of ['razon', 'ee', 'li', 'ls'] as const) expect(b[c]).toBeCloseTo(a[c]! * 10, 8);
    expect([b.cv, b.precision, b.num, b.den]).toEqual([a.cv, a.precision, a.num, a.den]);
    expect(hundred.value).toEqual({ kind: 'ratio', label: 'Por cada 100 mujeres', unit: null, reference: { value: 100, label: 'Paridad' } });
    expect(thousand.value.reference!.value).toBe(1000);
    expect(thousand.texts.reading).toBe('{razon} hombres por cada 1000 mujeres');
  });

  it('the not specified that change the figure, and how many', async () => {
    const [out, all] = await Promise.all((['exclude', 'include'] as const).map((missing) => run({ preset: 'monolinguismo', missing })));
    expect([out.rows[0].razon, all.rows[0].razon]).toEqual([expect.closeTo(24.333333, 5), expect.closeTo(23.174603, 5)]);
    // Person 22, who speaks an indigenous language and did not say whether Spanish.
    expect(out.texts.missing).toMatch(/^Se excluye 1 registro con «No especificado» en «Habla español»: no cuenta en ninguna/);
    expect(all.texts.missing).toMatch(/^El registro .* cuenta en la parte de la razón que no usa esa variable\.$/);
    expect(out.warnings.map((w) => w.code)).not.toContain('missing_no_effect');
  });

  it('one the user writes: its name, or its parts in quotes', async () => {
    const own = { numerator: [age(80, null)], denominator: [age(15, 64)] };
    const plain = await run(own);
    expect(plain.rows[0].indicador).toBe('«Edad: de 80 años y más» por cada 100 «Edad: de 15 a 64 años»');
    const named = await run({ numerator: [age(80, null, 'mayores de 80')], denominator: [age(15, 64, 'adultos')], ratioName: 'Mi razón' });
    expect(named.rows[0]).toMatchObject({ indicador: 'Mi razón', criterio: 'Toda la población', razon: plain.rows[0].razon });
    expect(named.texts.reading).toBe('{razon} mayores de 80 por cada 100 adultos');
    expect(named.inputs.ratio).toMatchObject({ preset: null, criterion: null, multiplier: 100 });
  });

  it('several conditions of one part are met at once', async () => {
    const men = { variable: 'sexo', valores: ['hombre'] };
    const result = await run({ numerator: [men, age(65, null)], denominator: [age(15, 64)] });
    const byAge = await run({ numerator: [age(65, null)], denominator: [age(15, 64)], breakdowns: ['sexo'] });
    expect(result.rows[0].num).toBe(byAge.rows.find((r) => r.desagregaciones.sexo === 'hombre')!.num);
  });

  it('an omitted ratio does not leave its numerator, that would give it back', async () => {
    const result = await run({ preset: 'relacion_hombres_mujeres', group: 'entidad', lowPrecision: 'omit' });
    const low = result.rows.find((r) => r.precision === 'baja')!;
    expect(low).toMatchObject({ razon: null, num: null, ee: null, den: expect.any(Number), motivo: expect.stringContaining('30 registros') });
  });
});

describe('a file that brings the criterion already computed', () => {
  const column = { name: 'habla_y_se_considera', role: 'dichotomous', label: 'Habla y se considera', positiveValue: 'si',
    categories: [{ code: 'si', label: 'Sí' }, { code: 'no', label: 'No' }] };
  const withColumn = { ...metadata, columns: [...metadata.columns, column], fileColumns: [...metadata.fileColumns, column.name] };
  const source = (sql: string) => `(SELECT *, ${sql} AS habla_y_se_considera FROM data)`;
  const codes = async (sql: string, criterion: 'lengua' | 'habla_y_se_considera') =>
    (await run({ preset: 'relacion_hombres_mujeres', criterion }, withColumn, source(sql))).warnings
      .filter((w) => w.code === 'criterion_differs_from_file').map((w) => w.message);
  const both = `CASE WHEN habla_lengua_indigena = 'habla' AND pertenencia_indigena = 'si' THEN 'si' ELSE 'no' END`;

  it('warns when they differ, and says in how many records', async () => {
    expect(await codes(both, 'habla_y_se_considera')).toEqual([]);
    expect(await codes(`'no'`, 'habla_y_se_considera')).toEqual([expect.stringMatching(/«habla_y_se_considera» del archivo no coincide .* en \d+ registros/)]);
    expect(await codes(`'no'`, 'lengua')).toEqual([]);
  });
});

describe('a place without enough sample', () => {
  // `cobertura_muestral` is not in this case: a made-up one, with entity C as the insufficient place.
  const insufficient: VariableMetadata = {
    ...metadata, certainty: { column: 'cob', codes: ['x'], insufficientCodes: ['3'] }, fileColumns: [...metadata.fileColumns, 'cob'],
  };
  const source = `(SELECT * REPLACE (CASE WHEN entidad = '03' THEN 'no_especificado' ELSE pertenencia_indigena END AS pertenencia_indigena),
    CASE WHEN entidad = '03' THEN '3' ELSE '2' END AS cob FROM data)`;
  const placeC = async (request: Partial<TemplateRequest>) =>
    (await run({ ...request, group: 'entidad' }, insufficient, source)).rows.find((r) => r.cve === '03')!;

  it('has no figure when any variable of the ratio, or of its criterion, has no answers there', async () => {
    const preset = 'relacion_hombres_mujeres';
    for (const criterion of ['autoadscripcion', 'habla_y_se_considera'] as const) {
      expect(await placeC({ preset, criterion })).toMatchObject({ razon: null, num: null, den: null, precision: 'sin información' });
    }
    expect((await placeC({ preset, criterion: 'lengua' })).precision).not.toBe('sin información');
    expect((await placeC({ preset })).razon).toBeCloseTo(108.62069, 5);
  });
});
