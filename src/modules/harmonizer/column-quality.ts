import { quoteIdent } from '../analysis/recipe.js';
import { jsTrimSql, matchesCodesSql } from './column-checks.js';

export interface QualityColumn {
  name: string;
  fileColumn: string;
  missingCodes: string[];
  /** NULLs that were declared codes at export time. Legacy files may lack that count. */
  collapsedCount?: number | null;
}

export interface ColumnQuality {
  column: string;
  valid: number;
  unspecified: number | null;
  notApplicable: number | null;
}

/** Each query counts all requested variables in one scan of the edition or resource. */
export function qualitySql(columns: QualityColumn[], filter: string | null = null): string {
  const counts = columns.flatMap((column) => {
    const value = quoteIdent(column.fileColumn);
    const blank = `${jsTrimSql(`CAST(${value} AS VARCHAR)`)} = ''`;
    const missing = matchesCodesSql(value, column.missingCodes);
    return [
      `count(*) FILTER (WHERE ${blank})`,
      `count(*) FILTER (WHERE NOT (${blank}) AND (${missing}))`,
    ];
  });
  return `SELECT ${['count(*)', ...counts].join(', ')} FROM data${filter ? ` WHERE ${filter}` : ''}`;
}

export function readQuality(columns: QualityColumn[], row: unknown[]): ColumnQuality[] {
  const total = Number(row[0]);
  return columns.map((column, i) => {
    const blank = Number(row[2 * i + 1]);
    const retained = Number(row[2 * i + 2]);
    const collapsed = column.collapsedCount === undefined ? 0 : column.collapsedCount;
    const unresolved = collapsed === null ? blank > 0 : collapsed > blank;
    return {
      column: column.name,
      valid: total - blank - retained,
      unspecified: unresolved ? null : retained + (collapsed ?? 0),
      notApplicable: unresolved ? null : blank - (collapsed ?? 0),
    };
  });
}
