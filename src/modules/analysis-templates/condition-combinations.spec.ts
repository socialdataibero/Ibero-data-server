import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import { listTemplates } from './template-catalog.js';
import { templateMetadata, type VariableMetadata } from './template-metadata.js';
import { planTemplate, runTemplate, type TemplateRequest } from './template-run.js';

const fixture = (path: string) => fileURLToPath(new URL(`../../../test/fixtures/templates/${path}`, import.meta.url));
const metadata = templateMetadata(
  parseSourceMetadata(JSON.parse(readFileSync(fixture('combinaciones/metadatos.json'), 'utf8')))!)!;
const analysis = new AnalysisService({ threads: '2' });

function without(...names: string[]): VariableMetadata {
  return {
    ...metadata,
    columns: metadata.columns.filter((c) => !names.includes(c.name)),
    concepts: Object.fromEntries(Object.entries(metadata.concepts).filter(([, name]) => !names.includes(name!))),
  };
}
const run = (request: Partial<TemplateRequest>, over = metadata, source = 'data') =>
  runTemplate({ templateId: 'combinations', ...request }, over, (queries, filter) =>
    analysis.runInternalQueries(
      fixture('combinaciones/entrada.parquet'),
      queries.map((sql) => sql.replaceAll(/\bFROM data\b/g, `FROM ${source}`)),
      filter,
    ));
const listed = (over: VariableMetadata) => listTemplates(over).find((t) => t.id === 'combinations')!;
const codeOf = (request: Partial<TemplateRequest>, over = metadata) => {
  try {
    planTemplate({ templateId: 'combinations', ...request }, over);
    return null;
  } catch (err) {
    return (err as { response: { code: string } }).response.code;
  }
};
const yes = (variable: string, etiqueta: string) => ({ variable, valores: ['1'], etiqueta });

describe('the combinations an edition offers', () => {
  it('the three with a name, or only those whose variables are there', () => {
    expect(listed(metadata).combinations!.map((c) => [c.id, c.criterion])).toEqual([
      ['lengua_autoadscripcion', null],
      ['indigena_afro', null],
      ['hablantes_autoadscripcion_afro', 'lengua'],
    ]);
    expect(listed(without('AFRO')).combinations!.map((c) => c.id)).toEqual(['lengua_autoadscripcion']);
    expect(listed(without('HLI')).combinations).toEqual([]);
  });

  it('needs two yes/no variables', () => {
    expect(listed(without('HLI')).compatible).toBe(true);
    expect(listed(without('HLI', 'AFRO')).compatible).toBe(false);
  });
});

describe('what the combinations do not take', () => {
  it.each<[string, Partial<TemplateRequest>]>([
    ['template_input_count', {}],
    ['template_input_count', { conditions: ['HLI'] }],
    ['template_preset_and_parts', { preset: 'indigena_afro', conditions: ['HLI', 'AFRO'] }],
    ['template_preset_unavailable', { preset: 'otra' }],
    ['template_criterion_not_allowed', { preset: 'hablantes_autoadscripcion_afro', criterion: 'autoadscripcion' }],
    ['template_condition_not_yes', { conditions: ['HLI', { variable: 'AFRO', valores: ['3'], etiqueta: 'no' }] }],
    ['template_variable_in_two_roles', { conditions: ['HLI', 'HLI'] }],
    ['template_variable_in_two_roles', { conditions: ['HLI', 'AFRO'], criterion: 'lengua' }],
    ['template_variable_in_two_roles', { conditions: ['HLI', 'AFRO'], breakdowns: ['AFRO'] }],
    ['template_variable_in_two_roles', { conditions: ['AUTOADS', 'AFRO'], criterion: 'lengua', breakdowns: ['HLI'] }],
  ])('%s', (code, request) => {
    expect(codeOf(request)).toBe(code);
  });
});

describe('a set of conditions of one\'s own', () => {
  it('builds the names from the short labels, in the order of the conditions', async () => {
    const result = await run({ conditions: [yes('AFRO', 'es afro'), yes('AUTOADS', 'Se considera'), yes('HLI', 'habla')] });
    expect(result.rows.map((r) => [r.corte_codigo, r.corte])).toEqual([
      ['111', 'Es afro, se considera y habla'],
      ['110', 'Es afro y se considera'],
      ['101', 'Es afro y habla'],
      ['100', 'Sólo es afro'],
      ['011', 'Se considera y habla'],
      ['010', 'Sólo se considera'],
      ['001', 'Sólo habla'],
      ['000', 'Ninguna'],
      ['al_menos_una', 'Cumple al menos una'],
      ['todas', 'Cumple todas'],
    ]);
    const shares = result.rows.filter((r) => r.fila === 'combinación').map((r) => r.proporcion!);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(result.texts.reading).toBeUndefined();
    expect(result.inputs.combination).toMatchObject({ preset: null, criterion: null });
  });

  it('says the variable when its "yes" is only called «Sí»', () => {
    const over = {
      ...metadata,
      columns: metadata.columns.map((c) => (c.name === 'AFRO' ? { ...c, positiveLabel: 'Sí', label: 'Afrodescendiente' } : c)),
    };
    const { yes: option } = listed(over).inputs[0].options.find((o) => o.column === 'AFRO')!;
    expect(option).toEqual({ code: '1', label: 'Afrodescendiente' });
    const { variable } = planTemplate({ templateId: 'combinations', conditions: ['AUTOADS', 'AFRO'] }, over);
    expect(variable!.categories!.slice(0, 3).map((c) => c.label)).toEqual([
      'Se considera indígena y afrodescendiente', 'Sólo se considera indígena', 'Sólo afrodescendiente',
    ]);
  });

  it('nobody meets all: the row that says so is 0, not missing', async () => {
    const result = await run({ conditions: ['AUTOADS', 'AFRO'] }, metadata, `(SELECT * REPLACE ('3' AS AFRO) FROM data)`);
    expect(result.rows.map((r) => r.corte_codigo)).toEqual(['10', '00', 'al_menos_una', 'todas']);
    expect(result.rows.at(-1)).toMatchObject({ num: 0, proporcion: 0, ee: 0, precision: 'no definida' });
  });

  it('nobody meets any: the row of any is 0', async () => {
    const result = await run({ conditions: ['AUTOADS', 'AFRO'] }, metadata,
      `(SELECT * REPLACE ('3' AS AFRO, '3' AS AUTOADS) FROM data)`);
    expect(result.rows.map((r) => [r.corte_codigo, r.num === 0])).toEqual([
      ['00', false], ['al_menos_una', true], ['todas', true],
    ]);
  });
});

describe('texts and warnings', () => {
  it('says whom the 100% is and warns of different universes', async () => {
    const { texts, warnings } = await run({ preset: 'lengua_autoadscripcion' });
    expect(texts).toMatchObject({
      title: 'Personas según lengua indígena y autoadscripción indígena',
      subtitle: 'Población de 3 años y más',
      reading: 'De cada 100 personas de 3 años y más, 46.5 hablan lengua indígena y se consideran indígenas, 20.7 sólo se consideran y 7.9 sólo hablan.',
    });
    expect(warnings.map((w) => w.code)).toContain('common_universe');
  });

  it('with a population, it is part of the title and of the 100%', async () => {
    const { texts, rows } = await run({ preset: 'hablantes_autoadscripcion_afro' });
    expect(texts.title).toBe('Personas según autoadscripción indígena y afrodescendiente, entre hablantes de lengua indígena');
    expect(texts.note).toContain('Porcentaje respecto a la población de 3 años y más, entre hablantes de lengua indígena.');
    expect(rows[0].den).toBe(272);
  });

  it('one universe for all: no warning', async () => {
    const { warnings, texts } = await run({ conditions: ['AUTOADS', 'AFRO'] });
    expect(warnings.map((w) => w.code)).not.toContain('common_universe');
    expect(texts.note).toContain('Porcentaje respecto a toda la población.');
  });
});
