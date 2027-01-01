import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import { isGapComparison } from './gap.js';
import { listTemplates } from './template-catalog.js';
import { templateMetadata, type VariableMetadata } from './template-metadata.js';
import { planTemplate, runTemplate, type TemplateRequest } from './template-run.js';
import { templateTable } from './template-table.js';

const fixture = (path: string) => fileURLToPath(new URL(`../../../test/fixtures/templates/${path}`, import.meta.url));
const metadata = templateMetadata(parseSourceMetadata(JSON.parse(readFileSync(fixture('brecha/metadatos.json'), 'utf8')))!)!;
const analysis = new AnalysisService({ threads: '2' });

function without(...names: string[]): VariableMetadata {
  return {
    ...metadata,
    columns: metadata.columns.filter((c) => !names.includes(c.name)),
    concepts: Object.fromEntries(Object.entries(metadata.concepts).filter(([, name]) => !names.includes(name!))),
  };
}
const run = (request: Partial<TemplateRequest>, over = metadata, templateId = 'gap') =>
  runTemplate({ templateId, ...request }, over, (queries, filter) =>
    analysis.runInternalQueries(fixture('brecha/entrada.parquet'), queries, filter));
const listed = (over: VariableMetadata) => listTemplates(over).find((t) => t.id === 'gap')!;
const codeOf = (request: Partial<TemplateRequest>, over = metadata) => {
  try {
    planTemplate({ templateId: 'gap', ...request }, over);
    return null;
  } catch (err) {
    return (err as { response: { code: string } }).response.code;
  }
};
const illiterate = [{ variable: 'ALFABET', valores: ['2'] }];
const speakers = { variable: 'HLI', a: '1', b: '3' };

describe('the gaps an edition offers', () => {
  it('those whose variables are there, with every column they use', () => {
    // The synthetic file has no schooling in years.
    expect(listed(metadata).gaps!.map((g) => [g.id, g.columns])).toEqual([
      ['analfabetismo_lengua', ['ALFABET', 'HLI']],
      ['analfabetismo_hablantes_sexo', ['ALFABET', 'SEXO', 'HLI']],
      ['hablantes_entidad', ['HLI']],
    ]);
    expect(listed(without('ALFABET')).gaps!.map((g) => g.id)).toEqual(['hablantes_entidad']);
    // Without the age there is no telling who is 15 years old.
    expect(listed(without('EDAD')).gaps!.map((g) => g.id)).toEqual(['hablantes_entidad']);
  });

  it('compares any variable of categories, with its valid answers', () => {
    const { variables } = listed(metadata).inputs.find((i) => i.name === 'compare')!;
    expect(variables!.find((v) => v.column === 'HLI')!.categories.map((c) => c.code)).toEqual(['1', '3']);
    expect(variables!.map((v) => v.column)).toContain('SEXO');
    expect(variables!.map((v) => v.column)).not.toContain('ENT');
  });

  it('needs no indigenous variable', async () => {
    const over = without('HLI', 'AUTOADS', 'HESPANOL');
    expect(listed(over)).toMatchObject({ compatible: true, gaps: [] });
    const { rows } = await run({ conditions: illiterate, compare: { variable: 'SEXO', a: '3', b: '1' } }, over);
    expect(rows[0].brecha).toMatchObject({ a: { nombre: 'Mujer' }, b: { nombre: 'Hombre' } });
  });

  it('knows who cannot read by a yes/no variable too', () => {
    const over = {
      ...metadata,
      columns: metadata.columns.map((c) => c.name === 'ALFABET'
        ? { ...c, role: 'dichotomous', positiveValue: '1', positiveLabel: 'Sí', categories: [{ code: '1', label: 'Sí' }, { code: '2', label: 'No' }, { code: '9', label: 'No especificado' }] }
        : c),
    };
    expect(listed(over).gaps![0].conditions).toMatchObject([{ variable: 'ALFABET', valores: ['2'] }]);
  });
});

describe('what a gap does not take', () => {
  it.each<[string, Partial<TemplateRequest>]>([
    ['template_input_count', { compare: speakers }],
    ['template_condition_or_measure', { conditions: illiterate, measure: 'EDAD', compare: speakers }],
    ['template_preset_and_parts', { preset: 'analfabetismo_lengua', compare: speakers }],
    ['template_preset_unavailable', { preset: 'escolaridad_lengua' }],
    ['template_criterion_not_allowed', { preset: 'analfabetismo_lengua', criterion: 'autoadscripcion' }],
    ['template_compare_categories', { conditions: illiterate }],
    ['template_compare_categories', { conditions: illiterate, compare: { variable: 'HLI', a: '1', b: '1' } }],
    ['template_compare_categories', { conditions: illiterate, compare: { variable: 'HLI', a: '1' } }],
    ['template_compare_categories', { conditions: illiterate, compare: { variable: 'HLI', a: '1', b: '9' } }],
    ['template_compare_categories', { conditions: illiterate, mode: 'reference', group: 'ENT', compare: speakers }],
    ['template_input_required', { preset: 'hablantes_entidad' }],
    ['template_input_role_mismatch', { conditions: illiterate, compare: { variable: 'ENT', a: '01', b: '02' } }],
    ['template_variable_in_two_roles', { conditions: ['HLI'], compare: speakers }],
    ['template_variable_in_two_roles', { conditions: ['HLI'], compare: { criterion: 'lengua' } }],
    ['template_variable_in_two_roles', { conditions: illiterate, compare: speakers, criterion: 'lengua' }],
    ['template_variable_in_two_roles', { conditions: illiterate, compare: speakers, group: 'HLI' }],
    ['template_variable_in_two_roles', { conditions: illiterate, compare: speakers, breakdowns: ['HLI'] }],
    ['template_variable_in_two_roles', { preset: 'hablantes_entidad', group: 'HLI' }],
  ])('%s', (code, request) => {
    expect(codeOf(request)).toBe(code);
  });

  it('a comparison is a variable with its categories or a criterion', () => {
    expect([speakers, { criterion: 'lengua' }, { criterion: 'lengua', a: 'no', b: 'si' }].every(isGapComparison)).toBe(true);
    for (const wrong of [{}, 'HLI', null, [], { a: '1', b: '3' }, { criterion: 'otro' }, { ...speakers, criterion: 'lengua' }, { ...speakers, c: '1' }, { variable: 'HLI', a: 1 }]) {
      expect(isGapComparison(wrong)).toBe(false);
    }
  });
});

describe('the figures of a gap', () => {
  it('swapping A and B changes the sign and turns the quotient over, not the error', async () => {
    const [one, other] = await Promise.all([{ criterion: 'lengua' as const }, { criterion: 'lengua' as const, a: 'no', b: 'si' }]
      .map(async (compare) => (await run({ conditions: illiterate, compare })).rows[0].brecha!));
    expect(other.diferencia).toBeCloseTo(-one.diferencia!, 12);
    expect(other.cociente).toBeCloseTo(1 / one.cociente!, 12);
    expect(other.ee_diferencia).toBeCloseTo(one.ee_diferencia!, 12);
    expect(other.a.nombre).toBe('No habla lengua indígena');
  });

  it('each group is the figure of the proportion of that group', async () => {
    const gap = (await run({ conditions: illiterate, compare: { variable: 'SEXO', a: '3', b: '1' } })).rows[0].brecha!;
    const { rows } = await run({ conditions: illiterate, group: 'SEXO' }, metadata, 'proportion');
    for (const [side, code] of [[gap.a, '3'], [gap.b, '1']] as const) {
      const row = rows.find((r) => r.grupo_codigo === code)!;
      expect(side.cifra).toBeCloseTo(row.proporcion!, 12);
      expect(side.ee).toBeCloseTo(row.ee!, 12);
      expect(side.casos).toBe(row.casos);
    }
  });

  it('by three breakdowns, each category compares inside itself', async () => {
    const { rows } = await run({ measure: 'EDAD', compare: speakers, group: 'ENT', breakdowns: ['SEXO', 'AUTOADS', 'ALFABET'] });
    const cell = rows.find((r) => r.es_total && r.desagregaciones.SEXO === '3' && r.desagregaciones.AUTOADS === null && r.desagregaciones.ALFABET === null)!;
    const { rows: bySex } = await run({ measure: 'EDAD', compare: speakers, breakdowns: ['SEXO'] });
    // DuckDB adds up in parallel: the last digits depend on the order.
    const rounded = (gap: unknown) =>
      JSON.parse(JSON.stringify(gap), (_, v) => (typeof v === 'number' ? Number(v.toPrecision(12)) : v));
    expect(rounded(cell.brecha)).toEqual(rounded(bySex.find((r) => r.desagregaciones.SEXO === '3')!.brecha));
  });

  it('against the total, a «no especificado» group leaves the total too, or is one more category', async () => {
    const request = { measure: 'EDAD', mode: 'reference' as const, group: 'HLI' };
    const [out, all] = await Promise.all((['exclude', 'include'] as const).map((missing) => run({ ...request, missing })));
    expect(out.rows.map((r) => r.grupo_codigo)).toEqual(['1', '3', '']);
    expect(all.rows.map((r) => r.grupo_codigo)).toEqual(['1', '3', '9', '']);
    for (const { rows } of [out, all]) {
      const sum = rows.reduce((n, r) => n + r.brecha!.a.den!, 0);
      expect(rows[0].brecha!.b).toMatchObject({ nombre: 'Total', den: sum });
    }
    expect(all.rows[0].brecha!.b.den).toBeGreaterThan(out.rows[0].brecha!.b.den!);
  });

  it('a census has the difference and no error', async () => {
    const { rows, warnings } = await run({ conditions: illiterate, compare: speakers }, { ...metadata, design: 'census' });
    expect(rows[0].brecha).toMatchObject({ ee_diferencia: null, li_diferencia: null, cabe_en_margen: null, estado: 'sin error de muestreo' });
    expect(rows[0].brecha!.diferencia).not.toBeNull();
    expect(warnings.map((w) => w.code)).toContain('census_source');
  });

  it('a sample without its design says so', async () => {
    const { rows } = await run({ conditions: illiterate, compare: speakers }, without('ESTRATO', 'UPM'));
    expect(rows[0].brecha).toMatchObject({ ee_diferencia: null, estado: 'diseño no declarado', a: { precision: 'diseño no declarado' } });
  });

  it('omitting a figure of low precision takes the difference with it', async () => {
    const { rows } = await run({ conditions: illiterate, compare: speakers, lowPrecision: 'omit' });
    expect(rows[0].brecha).toMatchObject({
      a: { precision: 'moderada' }, b: { cifra: null, num: null, precision: 'baja' },
      diferencia: null, cociente: null, estado: 'omitida',
    });
  });
});

describe('texts, warnings and table', () => {
  it('says the figures in words, and when the difference is within the margin', async () => {
    const { texts, warnings, value } = await run({ preset: 'analfabetismo_lengua', group: 'ENT' });
    expect(texts).toMatchObject({
      title: 'Analfabetismo: hablantes frente al resto por entidad',
      subtitle: 'Población de 15 años y más',
      reading: 'De cada 100 hablantes de lengua indígena de 15 años y más, 25.3 no saben leer y escribir; de cada 100 que no hablan, 10.7: 14.5 puntos de diferencia. Cabe en el margen de error de la muestra: con estos datos no se puede afirmar que un grupo esté por encima del otro.',
    });
    expect(texts.missing).toMatch(/^Se excluyen \d+ registros con «No especificado» en «Alfabetismo»\..*Quienes no especificaron «Habla lengua indígena» \(\d+ registros\) no están en ninguno/);
    expect(warnings.map((w) => w.code)).toEqual(['gap_within_margin', 'gap_without_quotient', 'empty_universe', 'low_precision']);
    expect(value).toEqual({ kind: 'gap', of: 'proportion', label: 'Diferencia', unit: 'puntos' });
  });

  it('against the total, names it', async () => {
    const { texts, rows } = await run({ preset: 'hablantes_entidad', group: 'ENT' });
    expect(texts.title).toBe('Hablantes de lengua indígena: cada entidad frente a Todo el país');
    expect(texts.reading).toBeUndefined();
    expect(rows.every((r) => !r.es_total)).toBe(true);
  });

  it('is saved in percentages and points; a mean, in its unit', async () => {
    const table = templateTable(await run({ preset: 'analfabetismo_lengua', breakdowns: ['SEXO'] }));
    expect(table.columns.slice(-4)).toEqual(['cabe_en_margen', 'estado', 'motivo', 'es_total']);
    expect(table.rows[0]).toMatchObject({
      compara_a: 'Habla lengua indígena', cifra_a: 25.26, cifra_b: 10.73, diferencia: 14.53, cociente: 2.35, cabe_en_margen: 'sí', desag_sexo: 'Todos',
    });
    expect(table.rows[0].ee_diferencia).toBeCloseTo(9.213017, 5);
    expect(Object.keys(table.types).every((c) => table.columns.includes(c))).toBe(true);
    const [mean] = templateTable(await run({ measure: 'EDAD', compare: speakers })).rows;
    expect(mean.diferencia).toBeCloseTo((mean.cifra_a as number) - (mean.cifra_b as number), 1);
  });
});
