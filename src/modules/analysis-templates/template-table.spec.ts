import { templateTable } from './template-table.js';
import type { ResultRow, TemplateResult } from './template-run.js';

const row = (over: Partial<ResultRow>): ResultRow => ({
  fuente: 'Censo', edicion: 2020, indicador: 'Habla lengua', criterio: null, nivel: 'entidad',
  cve: '01', nombre: 'Aguascalientes', grupo_codigo: null, grupo: null, fila: null, corte_codigo: null,
  corte: null, desagregaciones: {}, num: 25, den: 200, den_total: null, ee: null, ee_total: null,
  ee_num: null, casos: 10, casos_total: null, casos_num: null,
  proporcion: null, promedio: null, razon: null, cv: null, li: null, ls: null, precision: 'sin error de muestreo', motivo: '',
  proporcion_total: null, cv_total: null, li_total: null, ls_total: null, precision_total: null, motivo_total: null,
  cv_num: null, li_num: null, ls_num: null, precision_num: null, motivo_num: null, brecha: null, es_total: true, ...over,
});

const result = (kind: 'proportion' | 'mean' | 'ratio', rows: ResultRow[], breakdowns: TemplateResult['dimensions']['breakdowns'] = []) =>
  ({ value: { kind, label: '', unit: null }, dimensions: { group: null, series: null, breakdowns }, rows }) as unknown as TemplateResult;

describe('templateTable', () => {
  it('adds the percentage, drops empty columns and labels breakdowns', () => {
    const t = templateTable(result('proportion', [
      row({ desagregaciones: { SEXO: null }, proporcion: 0.125 }),
      row({ desagregaciones: { SEXO: '2' }, num: 1, den: 3, proporcion: 1 / 3, es_total: false }),
      row({ desagregaciones: { SEXO: '2' }, num: 0, den: 0, es_total: false }),
    ], [{ column: 'SEXO', label: 'Sexo', categories: [{ code: '2', label: 'Mujer' }] }]));

    expect(t.columns).toEqual(['fuente', 'indicador', 'nivel', 'cve', 'nombre', 'edicion', 'desag_sexo_codigo', 'desag_sexo', 'porcentaje', 'num', 'den', 'casos', 'precision', 'motivo', 'es_total']);
    expect(t.rows.map((r) => [r.desag_sexo_codigo, r.desag_sexo, r.porcentaje, r.es_total])).toEqual([
      ['*', 'Todos', 12.5, 'sí'], ['2', 'Mujer', 33.33, 'no'], ['2', 'Mujer', null, 'no'],
    ]);
    expect(t.types).toMatchObject({ porcentaje: 'DOUBLE', num: 'DOUBLE', casos: 'BIGINT' });
  });

  it('uses the mean as is, and the total base when there is one', () => {
    expect(templateTable(result('mean', [row({ num: 300, den: 4, promedio: 75 })])).rows[0].promedio).toBe(75);
    const t = templateTable(result('proportion', [row({ den_total: 1000, proporcion: 0.125, proporcion_total: 0.025 })]));
    expect(t.rows[0]).toMatchObject({ porcentaje: 12.5, porcentaje_total: 2.5 });
    expect(templateTable(result('proportion', [row({ ee: 0.012 })])).rows[0].ee).toBeCloseTo(1.2);
  });

  it('a ratio goes with its multiplier already, like its error and its interval', () => {
    const t = templateTable(result('ratio', [row({ razon: 95.28507, ee: 0.25, li: 94.9, ls: 95.7 })]));
    expect(t.rows[0]).toMatchObject({ razon: 95.29, ee: 0.25, li: 94.9, ls: 95.7 });
    expect(t.types.razon).toBe('DOUBLE');
    expect(t.columns).not.toContain('porcentaje');
  });

  it('scales the interval of a proportion like its error, not its coefficient of variation nor the count', () => {
    const [saved] = templateTable(result('proportion', [
      row({ li: 0.1, ls: 0.15, cv: 0.2, li_num: 20, precision: 'moderada', num: null, den: null }),
    ])).rows;
    expect(saved).toMatchObject({ li: 10, ls: 15, cv: 0.2, li_num: 20, precision: 'moderada', porcentaje: null });
    expect(templateTable(result('mean', [row({ li: 4, ls: 5 })])).rows[0]).toMatchObject({ li: 4, ls: 5 });
  });

  it('an omitted figure stays empty although its count and its base are there', () => {
    const [saved] = templateTable(result('proportion', [row({ precision: 'baja', motivo: 'coeficiente de variación de 30% o más' })])).rows;
    expect(saved).toMatchObject({ porcentaje: null, num: 25, den: 200, motivo: 'coeficiente de variación de 30% o más' });
  });

  it('keeps the error of the count in people and the three record counts as integers', () => {
    const t = templateTable(result('proportion', [row({ ee_num: 5.5, casos_total: 40, casos_num: 3 })]));
    expect(t.rows[0]).toMatchObject({ ee_num: 5.5, casos: 10, casos_total: 40, casos_num: 3 });
    expect(t.types).toMatchObject({ ee_num: 'DOUBLE', casos: 'BIGINT', casos_total: 'BIGINT', casos_num: 'BIGINT' });
  });
});
