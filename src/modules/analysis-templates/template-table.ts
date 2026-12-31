import type { ParquetColumnType } from '../analysis/analysis.service.js';
import type { ResultRow, TemplateResult } from './template-run.js';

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
  const valueColumn = { proportion: 'porcentaje', mean: 'promedio', ratio: 'razon' }[kind];
  const withTotal = proportion && has('den_total');

  const columns = [
    ...text,
    'edicion',
    ...breakdowns.flatMap((b) => [`desag_${b.column.toLowerCase()}_codigo`, `desag_${b.column.toLowerCase()}`]),
    valueColumn,
    ...(withTotal ? ['porcentaje_total'] : []),
    ...numbers,
    ...cases,
    ...precision,
    'es_total',
  ];
  const types: Record<string, ParquetColumnType> = { edicion: 'BIGINT', [valueColumn]: 'DOUBLE' };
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
    row[valueColumn] = rounded(proportion ? r.proporcion : kind === 'ratio' ? r.razon : r.promedio, proportion ? 100 : 1);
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
