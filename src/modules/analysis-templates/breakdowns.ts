import { BadRequestException } from '@nestjs/common';
import type { VariableMetadata, VariableMetadataColumn } from './template-metadata.js';

/**
 * Most breakdowns of one analysis, and most cells per condition. The largest result meant to fit
 * is an age pyramid by municipality of Oaxaca: 570 × 21 × 2 cells, which `checkCells` counts as
 * 48,048 with the totals and the empty keys.
 */
export const MAX_BREAKDOWNS = 3;
export const MAX_CELLS = 50_000;
export const MAX_BREAKDOWN_CATEGORIES = 30;

/** Every subset of `items`, the empty one first: the marginal combinations of the breakdowns. */
export function combinations<T>(items: T[]): T[][] {
  return items.reduce<T[][]>((all, item) => [...all, ...all.map((c) => [...c, item])], [[]]);
}

/** Checks the breakdowns asked for: known, splittable, and not used anywhere else. */
export function resolveBreakdowns(
  names: string[],
  roles: string[],
  metadata: VariableMetadata,
  used: VariableMetadataColumn[],
): VariableMetadataColumn[] {
  const unique = [...new Set(names)];
  if (unique.length > MAX_BREAKDOWNS) {
    fail('template_too_many_breakdowns', `Choose at most ${MAX_BREAKDOWNS} breakdowns.`, { max: MAX_BREAKDOWNS });
  }
  const taken = new Set(used.map(origin));
  return unique.map((name) => {
    const column = metadata.columns.find((c) => c.name === name);
    if (!column || !roles.includes(column.role) || !column.categories?.length) {
      fail('template_breakdown_unavailable', `"${name}" cannot be used as a breakdown.`, { variable: name });
    }
    checkBreakdownCategories(column, column.categories.length);
    if (taken.has(origin(column))) {
      fail('template_variable_in_two_roles', `"${column.label}" is already used in this analysis.`, { variable: name });
    }
    taken.add(origin(column));
    return column;
  });
}

/** The column of the file a variable is read from: age groups are still the age. */
export function origin(column: VariableMetadataColumn): string {
  return column.cutFrom ?? column.name;
}

/** Rejects, before running, a request with more cells per condition than `MAX_CELLS`. */
export function checkCells(
  group: VariableMetadataColumn | null,
  breakdowns: VariableMetadataColumn[],
  seriesCategories: number,
): void {
  if (breakdowns.length === 0) return;
  // A missing key is a category too; each split also has its marginal total.
  const size = (c: VariableMetadataColumn | null) => c ? new Set(c.categories?.map((k) => k.code).filter((code) => code !== '')).size + 1 : 0;
  const cells = breakdowns.reduce((n, b) => n * (size(b) + 1), (size(group) + 1) * Math.max(seriesCategories, 1));
  checkCellCount(cells);
}

/** Actual result counts also protect resources whose catalogs omit observed codes. */
export function checkCellCount(cells: number): void {
  if (cells > MAX_CELLS) {
    fail('template_too_many_cells', `This combination requires ${cells} cells, above the limit of ${MAX_CELLS}. Remove a breakdown and try again.`, {
      cells,
      cap: MAX_CELLS,
    });
  }
}

export function checkBreakdownCategories(column: VariableMetadataColumn, categories: number): void {
  if (categories > MAX_BREAKDOWN_CATEGORIES) {
    fail('template_too_many_categories', `"${column.label}" has ${categories} categories and "breakdowns" takes at most ${MAX_BREAKDOWN_CATEGORIES}.`, {
      input: 'breakdowns', variable: column.name, categories, max: MAX_BREAKDOWN_CATEGORIES,
    });
  }
}

function fail(code: string, message: string, params: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, params });
}
