import { quoteIdent } from '../analysis/recipe.js';
import { matchesCodesSql } from '../harmonizer/column-checks.js';
import type { VariableMetadataColumn } from './template-metadata.js';

/** The rules of a variable (its value, its universe, its "not specified" codes) as DuckDB SQL. */

export const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;
/** SQL of the value of a column: the column itself, or its expression (groups of a measure). */
export const valueSql = (column: VariableMetadataColumn) => column.expression ?? quoteIdent(column.name);
export const codeSql = (column: VariableMetadataColumn) => `CAST(${valueSql(column)} AS VARCHAR)`;

/** `col NOT IN (missing codes)`, or nothing when there are none or they are included. */
export function notMissing(column: VariableMetadataColumn, include: boolean): string {
  const codes = column.missingCodes ?? [];
  return include || codes.length === 0 ? '' : ` AND NOT (${matchesCodesSql(valueSql(column), codes)})`;
}

/** The universe rule of `column` as SQL (`EDAD >= 15`, false without a value), or `null`. */
export function ruleSql(column: VariableMetadataColumn): string | null {
  const rule = column.universeRule;
  return rule ? `COALESCE(TRY_CAST(${quoteIdent(rule.column)} AS DOUBLE) >= ${Number(rule.min)}, false)` : null;
}

/** In the universe of `column`: it was asked (not empty) and, with a rule, the rule holds. */
export function inUniverse(column: VariableMetadataColumn): string {
  const rule = ruleSql(column);
  return `${valueSql(column)} IS NOT NULL${rule ? ` AND ${rule}` : ''}`;
}

/** A "not specified" code inside the column's universe. */
export function isMissingSql(column: VariableMetadataColumn): string {
  const codes = column.missingCodes ?? [];
  const rule = ruleSql(column);
  return codes.length === 0
    ? 'false'
    : `${matchesCodesSql(valueSql(column), codes)}${rule ? ` AND ${rule}` : ''}`;
}
