import { BadRequestException } from '@nestjs/common';
import { codeSql, inUniverse, isMissingSql, lit, notMissing, ruleSql, valueSql } from './column-sql.js';
import type { VariableMetadataColumn } from './template-metadata.js';

/** Whole numbers, both ends included; `null` is «no limit». */
export type ConditionRange = [number | null, number | null];

/**
 * A condition as the contracts write it (`condicionDeEntrada`): a variable with one of `valores`
 * or, in a measure, inside one of `rangos`.
 */
export interface ConditionChoice {
  variable: string;
  valores?: string[];
  rangos?: ConditionRange[];
  /** How to say it, e.g. "educación superior"; without it, it is written from the choice. */
  etiqueta?: string;
}

/** The name of a yes/no variable alone stands for its `positiveValue`. */
export type ConditionInput = string | ConditionChoice;

export interface Condition {
  /** Tells conditions apart, also those of one variable: `HLI`, `EDAD[0,14][65,]`. */
  id: string;
  column: VariableMetadataColumn;
  /** What the request said, to give it back. */
  input: ConditionInput;
  /** What is counted, e.g. "Habla lengua indígena". */
  label: string;
  /** SQL, never NULL for a measure: the record meets it. Says nothing about the universe. */
  test: string;
}

const MAX_ITEMS = 100;
const KEYS = new Set(['variable', 'valores', 'rangos', 'etiqueta']);
const isText = (v: unknown, max: number) => typeof v === 'string' && v.trim() !== '' && v.length <= max;
const isList = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_ITEMS;

function isRange(value: unknown): value is ConditionRange {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [from, to] = value as unknown[];
  if (![from, to].every((n) => n === null || Number.isSafeInteger(n))) return false;
  if (from === null && to === null) return false;
  return from === null || to === null || (from as number) <= (to as number);
}

/** Whether `value` is written as a condition; whether its variable takes it is `resolveCondition`. */
export function isConditionInput(value: unknown): value is ConditionInput {
  if (typeof value === 'string') return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  if (Object.keys(c).some((k) => !KEYS.has(k)) || !isText(c.variable, 500)) return false;
  if (c.etiqueta !== undefined && !isText(c.etiqueta, 200)) return false;
  if ((c.valores === undefined) === (c.rangos === undefined)) return false;
  return c.valores !== undefined
    ? isList(c.valores) && c.valores.every((v) => isText(v, 500))
    : isList(c.rangos) && c.rangos.every(isRange);
}

/** The condition of `input` over its variable, already found in the metadata. */
export function resolveCondition(input: ConditionInput, column: VariableMetadataColumn): Condition {
  const positive = column.positiveValue;
  const yes = (given: ConditionInput, label?: string): Condition => ({
    id: column.name,
    column,
    input: given,
    label: label ?? column.positiveLabel ?? column.label,
    test: `${codeSql(column)} = ${lit(positive!)}`,
  });
  if (typeof input === 'string') return yes(input);

  const label = input.etiqueta?.trim();
  if (input.rangos) {
    if (column.role !== 'measure') {
      bad('template_condition_kind', `"${column.label}" is not a measure: choose its values, not ranges.`, {
        variable: column.name,
        expected: 'valores',
      });
    }
    const ranges = uniqueBy(input.rangos, ([from, to]) => `[${from ?? ''},${to ?? ''}]`).sort(
      (a, b) => (a[0] ?? -Infinity) - (b[0] ?? -Infinity) || (a[1] ?? Infinity) - (b[1] ?? Infinity),
    );
    return {
      id: `${column.name}${ranges.map(([from, to]) => `[${from ?? ''},${to ?? ''}]`).join('')}`,
      column,
      input,
      label: label ?? `${column.label}: ${ranges.map((r) => rangeText(r, column.unit)).join(' o ')}`,
      test: rangesSql(column, ranges),
    };
  }

  if (column.role === 'measure') {
    bad('template_condition_kind', `"${column.label}" is a measure: choose ranges, not values.`, {
      variable: column.name,
      expected: 'rangos',
    });
  }
  const values = [...new Set(input.valores)].sort();
  const known = column.categories && new Set(column.categories.map((c) => c.code));
  const unknown = values.filter((v) => column.missingCodes?.includes(v) || (known && !known.has(v)));
  if (unknown.length > 0) {
    bad(
      'template_condition_value_unknown',
      `"${column.label}" has no valid answer with code ${unknown.map((v) => `"${v}"`).join(', ')}.`,
      { variable: column.name, values: unknown },
    );
  }
  if (values.length === 1 && values[0] === positive) return yes(input, label);
  const labels = (column.categories ?? []).filter((c) => values.includes(c.code)).map((c) => c.label);
  return {
    id: `${column.name}=${JSON.stringify(values)}`,
    column,
    input,
    label: label ?? `${column.label}: ${(labels.length > 0 ? labels : values).join(' o ')}`,
    test: `${codeSql(column)} IN (${values.map(lit).join(', ')})`,
  };
}

/** Inside one of the ranges; false, not NULL, without a number. */
function rangesSql(column: VariableMetadataColumn, ranges: ConditionRange[]): string {
  const value = `TRY_CAST(${valueSql(column)} AS DOUBLE)`;
  const inside = ranges.map(([from, to]) =>
    [from === null ? null : `${value} >= ${Number(from)}`, to === null ? null : `${value} <= ${Number(to)}`]
      .filter((side) => side !== null)
      .join(' AND '),
  );
  return `COALESCE(${inside.map((side) => `(${side})`).join(' OR ')}, false)`;
}

function rangeText([from, to]: ConditionRange, unit?: string): string {
  const units = unit ? ` ${unit}` : '';
  if (to === null) return `de ${from}${units} y más`;
  if (from === null) return `hasta ${to}${units}`;
  return from === to ? `${from}${units}` : `de ${from} a ${to}${units}`;
}

/**
 * A measure asked to everyone (the age), or its groups: an empty cell is an answer that was not
 * specified. In any other variable it is a question that was not asked, outside the universe.
 */
export function emptyIsMissing(column: VariableMetadataColumn): boolean {
  const measured = column.role === 'measure' || column.cutFrom !== undefined;
  const asked = column.questionUniverse ?? column.universe;
  return measured && !column.universeRule && (asked === undefined || /^toda/i.test(asked));
}

/** The records that count and meet the condition. A "not specified" one never does. */
export function conditionMetSql({ column, test }: Condition): string {
  const rule = ruleSql(column);
  return `${rule ? `${rule} AND ` : ''}${test}${notMissing(column, false)}`;
}

/**
 * The records an estimate counts, given every variable it uses (numerator, denominator and
 * population): those in the universe of all of them and, without `include`, with an answer in all
 * of them. One variable out leaves the record out of every part of the figure.
 */
export function estimateBaseSql(columns: VariableMetadataColumn[], include: boolean): string {
  const bases = [...new Set(columns)].map((column) =>
    include && emptyIsMissing(column)
      ? (ruleSql(column) ?? 'true')
      : `${inUniverse(column)}${notMissing(column, include)}`,
  );
  return bases.join(' AND ') || 'true';
}

/** The "not specified" records of a variable used in a condition. */
export function conditionMissingSql(column: VariableMetadataColumn): string {
  if (!emptyIsMissing(column)) return isMissingSql(column);
  const codes = isMissingSql(column);
  const rule = ruleSql(column);
  return `(${valueSql(column)} IS NULL${codes === 'false' ? '' : ` OR ${codes}`})${rule ? ` AND ${rule}` : ''}`;
}

function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  return [...new Map(items.map((item) => [key(item), item])).values()];
}

function bad(code: string, message: string, params: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, params });
}
