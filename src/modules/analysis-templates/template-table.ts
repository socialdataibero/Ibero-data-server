import type { ParquetColumnType } from '../analysis/analysis.service.js';
import type { GapFigure, ResultRow, TemplateResult } from './template-run.js';

export interface TemplateTable {
  columns: string[];
  rows: Record<string, unknown>[];
  types: Record<string, ParquetColumnType>;
}

const TEXT_COLUMNS = ['fuente', 'indicador', 'criterio', 'nivel', 'cve', 'nombre', 'grupo_codigo', 'grupo', 'fila', 'corte_codigo', 'corte'] as const;
const NUMBER_COLUMNS = [
  'num', 'den', 'den_total', 'ee', 'ee_total', 'ee_num',
  'cv', 'li', 'ls', 'cv_total', 'li_total', 'ls_total', 'cv_num', 'li_num', 'ls_num',
] as const;
/** In a proportion these go in percentage points, like the percentage next to them. */
const SCALED = new Set<string>(['ee', 'ee_total', 'li', 'ls', 'li_total', 'ls_total']);
const PRECISION_COLUMNS = ['precision', 'motivo', 'precision_total', 'motivo_total', 'precision_num', 'motivo_num'] as const;
const CASE_COLUMNS = ['casos', 'casos_total', 'casos_num'] as const;

/** Rounded to two decimals; an empty figure stays empty even when its `num` and `den` are there. */
function rounded(value: number | null, scale: number): number | null {
  return value === null ? null : Math.round(value * scale * 100) / 100;
}

const SIDE_NUMBERS = ['num', 'den', 'ee', 'casos', 'cifra', 'cv', 'li', 'ls'] as const satisfies (keyof GapFigure)[];
const GAP_NUMBERS = [
  'diferencia', 'ee_diferencia', 'li_diferencia', 'ls_diferencia', 'cociente', 'ee_log_cociente', 'li_cociente', 'ls_cociente',
] as const;

/** The columns of a gap: those of each group with `_a` or `_b`, the difference and the quotient. */
function gapTypes(): Record<string, ParquetColumnType> {
  const side = (s: 'a' | 'b') => [
    ...SIDE_NUMBERS.map((c) => [`${c}_${s}`, c === 'casos' ? 'BIGINT' : 'DOUBLE']),
    [`precision_${s}`, 'VARCHAR'],
    [`motivo_${s}`, 'VARCHAR'],
  ];
  return Object.fromEntries([
    ['compara_a', 'VARCHAR'], ['compara_b', 'VARCHAR'], ...side('a'), ...side('b'),
    ...GAP_NUMBERS.map((c) => [c, 'DOUBLE']),
    ['cabe_en_margen', 'VARCHAR'], ['estado', 'VARCHAR'], ['motivo', 'VARCHAR'],
  ]) as Record<string, ParquetColumnType>;
}

/** A gap of a proportion goes in percentages and percentage points, as the other tables. */
function gapCells({ brecha }: ResultRow, proportion: boolean): Record<string, unknown> {
  const g = brecha!;
  const scale = proportion ? 100 : 1;
  const scaled = (value: number | null) => (value === null ? null : value * scale);
  const side = (s: 'a' | 'b') => {
    const f = g[s];
    return {
      [`num_${s}`]: f.num, [`den_${s}`]: f.den, [`ee_${s}`]: scaled(f.ee), [`casos_${s}`]: f.casos,
      [`cifra_${s}`]: rounded(f.cifra, scale), [`cv_${s}`]: f.cv, [`li_${s}`]: scaled(f.li), [`ls_${s}`]: scaled(f.ls),
      [`precision_${s}`]: f.precision, [`motivo_${s}`]: f.motivo,
    };
  };
  return {
    compara_a: g.a.nombre,
    compara_b: g.b.nombre,
    ...side('a'),
    ...side('b'),
    diferencia: rounded(g.diferencia, scale),
    ee_diferencia: scaled(g.ee_diferencia),
    li_diferencia: scaled(g.li_diferencia),
    ls_diferencia: scaled(g.ls_diferencia),
    cociente: rounded(g.cociente, 1),
    ee_log_cociente: g.ee_log_cociente,
    li_cociente: g.li_cociente,
    ls_cociente: g.ls_cociente,
    cabe_en_margen: g.cabe_en_margen === null ? null : g.cabe_en_margen ? 'sí' : 'no',
    estado: g.estado,
    motivo: g.motivo,
  };
}

/**
 * The table a published template result is saved as: the same columns as the CSV download (one
 * code and label column per breakdown, `*` and `Todos` for its total) plus the value itself, so the analysis reads
 * on its own without the template (a percentage for proportions, the mean for means, the ratio with
 * its multiplier for ratios; standard
 * errors and intervals of proportions in percentage points, those of the count in the units
 * counted).
 */
export function templateTable(result: TemplateResult): TemplateTable {
  const has = (c: keyof ResultRow) => result.rows.some((r) => r[c] !== null);
  const text = TEXT_COLUMNS.filter(has);
  const numbers = NUMBER_COLUMNS.filter(has);
  const cases = CASE_COLUMNS.filter(has);
  const precision = PRECISION_COLUMNS.filter(has);
  const breakdowns = result.dimensions.breakdowns ?? [];
  const { kind } = result.value;
  const proportion = kind === 'proportion';
  const gap = kind === 'gap';
  const valueColumn = { proportion: 'porcentaje', mean: 'promedio', ratio: 'razon', gap: 'diferencia' }[kind];
  const withTotal = proportion && has('den_total');

  const columns = [
    ...text,
    'edicion',
    ...breakdowns.flatMap((b) => [`desag_${b.column.toLowerCase()}_codigo`, `desag_${b.column.toLowerCase()}`]),
    ...(gap ? Object.keys(gapTypes()) : [valueColumn]),
    ...(withTotal ? ['porcentaje_total'] : []),
    ...numbers,
    ...cases,
    ...precision,
    'es_total',
  ];
  const types: Record<string, ParquetColumnType> = { edicion: 'BIGINT', [valueColumn]: 'DOUBLE', ...(gap ? gapTypes() : {}) };
  if (withTotal) types.porcentaje_total = 'DOUBLE';
  for (const c of numbers) types[c] = 'DOUBLE';
  for (const c of cases) types[c] = 'BIGINT';

  const rows = result.rows.map((r) => {
    const row: Record<string, unknown> = {};
    for (const c of text) row[c] = r[c];
    row.edicion = r.edicion;
    for (const b of breakdowns) {
      const code = r.desagregaciones[b.column];
      // `*` marks the marginal total, so a real category called «Todos» stays distinguishable.
      row[`desag_${b.column.toLowerCase()}_codigo`] = code ?? '*';
      row[`desag_${b.column.toLowerCase()}`] =
        code === null ? 'Todos' : (b.categories.find((c) => c.code === code)?.label ?? code);
    }
    if (gap) Object.assign(row, gapCells(r, result.value.of === 'proportion'));
    else row[valueColumn] = rounded(proportion ? r.proporcion : kind === 'ratio' ? r.razon : r.promedio, proportion ? 100 : 1);
    if (withTotal) row.porcentaje_total = rounded(r.proporcion_total, 100);
    for (const c of numbers) {
      const scaled = proportion && SCALED.has(c);
      row[c] = scaled && r[c] !== null ? (r[c] as number) * 100 : r[c];
    }
    for (const c of cases) row[c] = r[c];
    for (const c of precision) row[c] = r[c];
    row.es_total = r.es_total ? 'sí' : 'no';
    return row;
  });
  return { columns, rows, types };
}
