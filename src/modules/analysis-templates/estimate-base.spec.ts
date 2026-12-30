import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { expect, it } from 'vitest';
import { AnalysisService } from '../analysis/analysis.service.js';
import { ratioEstimatesSql, readRatioEstimates } from '../analysis/standard-error.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import { conditionMetSql, estimateBaseSql, resolveCondition } from './conditions.js';
import { columnOf, templateMetadata } from './template-metadata.js';
import { planTemplate } from './template-run.js';

/**
 * One filter for every variable of an estimate, over the synthetic case of the ratio, before the
 * template that uses it (ticket 9). Person 32 speaks an indigenous language and has no age: the
 * language is asked from 3 years, so the person counts in no part of these ratios.
 */
const fixture = (name: string) => fileURLToPath(new URL(`../../../test/fixtures/templates/razon/${name}`, import.meta.url));
const metadata = templateMetadata(parseSourceMetadata(JSON.parse(readFileSync(fixture('metadatos.json'), 'utf8'))))!;
const expected = parse(readFileSync(fixture('razon_esperado.csv'), 'utf8'), { columns: true }) as Record<string, string>[];
const analysis = new AnalysisService({ threads: '2' });

const LANGUAGE = 'habla_lengua_indigena';
const condition = (variable: string, value: string) =>
  resolveCondition({ variable, valores: [value] }, columnOf(metadata, variable)!);
const { design } = planTemplate({ templateId: 'proportion', conditions: [LANGUAGE] }, metadata);

it.each([
  ['Relación hombres-mujeres', 'Habla lengua indígena', [condition('sexo', 'hombre')], [condition('sexo', 'mujer')]],
  ['Monolingüismo', 'Hablantes', [condition('habla_espanol', 'no')], []],
] as const)('%s', async (indicator, criterion, above, below) => {
  const speaks = condition(LANGUAGE, 'habla');
  const columns = [speaks, ...above, ...below].map((c) => c.column);
  for (const [scenario, include] of [['excluir', false], ['incluir', true]] as const) {
    const base = estimateBaseSql(columns, include);
    const part = (own: readonly ReturnType<typeof condition>[]) => [base, ...[speaks, ...own].map(conditionMetSql)].join(' AND ');
    const query = { ...design, source: 'data', y: part(above), x: part(below), cases: part(below), keys: [] };
    const [rows] = await analysis.runInternalQueries(fixture('entrada.parquet'), [ratioEstimatesSql(query)], null);
    const [total] = readRatioEstimates(query, rows);
    const wanted = expected.find((r) =>
      r.escenario === scenario && r.indicador === indicator && r.criterio.startsWith(criterion) && r.cve === '00' && r.sexo === 'Todos')!;
    expect([total.y, total.x, total.cases]).toEqual([wanted.num, wanted.den, wanted.casos].map(Number));
    expect(total.se! * 100).toBeCloseTo(Number(wanted.ee), 5);
  }
});
