import { BadRequestException, NotFoundException } from '@nestjs/common';
import { quoteIdent } from '../analysis/recipe.js';
import { jsTrimNullableSql } from '../harmonizer/column-checks.js';
import {
  ratioEstimatesSql,
  readRatioEstimates,
  type RatioEstimate,
  type RatioQuery,
} from '../analysis/standard-error.js';
import { checkBreakdownCategories, checkCellCount, checkCells, combinations, origin, resolveBreakdowns } from './breakdowns.js';
import { codeSql, inUniverse, isMissingSql, lit, notMissing, ruleSql, rulesOf, valueSql } from './column-sql.js';
import {
  conditionMetSql,
  conditionMissingSql,
  estimateBaseSql,
  resolveCondition,
  type Condition,
  type ConditionInput,
} from './conditions.js';
import {
  ALL,
  ANY,
  combinationCategories,
  combinationPopulation,
  combinationTexts,
  combinationWarnings,
  DERIVED,
  planCombination,
  shortLabel,
  type CombinationPlan,
} from './condition-combinations.js';
import { fileCriterionSql } from './criteria.js';
import { chartsFor, MAP_YEARS, type ChartOffer } from './template-charts.js';
import {
  planRatio,
  ratioMissingSql,
  ratioPopulation,
  ratioSql,
  ratioTexts,
  ratioWarnings,
  type Multiplier,
  type RatioPlan,
  type RatioRequest,
} from './ratio.js';
import { distributionEstimatesSql } from './distribution-estimates.js';
import { gapEstimatesSql, readGapEstimates, type GapEstimate, type GapQuery } from './gap-estimates.js';
import {
  gapMissingSql,
  gapPopulation,
  gapSql,
  gapTexts,
  planGap,
  type GapComparison,
  type GapMode,
  type GapPlan,
  type GapRequest,
} from './gap.js';
import {
  differenceStep,
  finalStep,
  omitLowPrecision,
  type DifferenceStep,
  type FinalStepInput,
  type NoDesign,
  type Precision,
} from './final-step.js';
import {
  columnOf,
  columnWithRole,
  type TemplateEdition,
  type VariableMetadata,
  type VariableMetadataColumn,
} from './template-metadata.js';
import {
  CONDITION_ROLES,
  overCategoryLimit,
  findTemplate,
  type InputSpec,
  type LowPrecisionChoice,
  type MissingChoice,
  type TemplateDefinition,
} from './template-catalog.js';

/**
 * Runs one template over one resource: checks the choices against the variable metadata, builds
 * the DuckDB queries for estimates with their standard errors and turns their
 * rows into the result table of the proposal (section 3.6) with its roles, texts and warnings
 * (section 5.4). The orchestrator of the full plan will replace the hand-written SQL of each
 * template with recipes generated from JSON contracts; the shape of the answer stays.
 */

export interface TemplateRequest extends RatioRequest, Pick<GapRequest, 'mode' | 'compare'> {
  templateId: string;
  variable?: string;
  conditions?: ConditionInput[];
  measure?: string;
  group?: string | null;
  /** Variables that split every figure further; the result has each combination and its «Todos». */
  breakdowns?: string[];
  missing?: MissingChoice;
  lowPrecision?: LowPrecisionChoice;
  /** The edition of the analysis, when the resource has several (`template_edition_required`). */
  edition?: string | null;
}

/** The figure of one of the two groups of a gap, a share from 0 to 1 or a mean. */
export interface GapFigure {
  nombre: string;
  /** `null` in a figure «sin información» or omitted. */
  num: number | null;
  den: number | null;
  ee: number | null;
  casos: number;
  cifra: number | null;
  cv: number | null;
  li: number | null;
  ls: number | null;
  precision: Precision;
  motivo: string;
}

/** A row of a gap: its two figures, their difference (A − B) and their quotient (A ÷ B). */
export interface GapRow extends DifferenceStep {
  a: GapFigure;
  b: GapFigure;
}

/** One row of the result table. Column names are those of the proposal (section 3.6). */
export interface ResultRow {
  fuente: string;
  edicion: number | null;
  indicador: string;
  criterio: string | null;
  nivel: string;
  cve: string;
  nombre: string;
  grupo_codigo: string | null;
  grupo: string | null;
  /** Only in the combinations: one of them, or a row that sums several and is not part of the 100%. */
  fila: 'combinación' | 'derivada' | null;
  /** Distribution category code or proportion condition id (`Condition.id`), independent of its label. */
  corte_codigo: string | null;
  corte: string | null;
  /** Category code of each breakdown (by column); `null` is «Todos» and `''` an empty cell. */
  desagregaciones: Record<string, string | null>;
  /**
   * `null` in a figure «sin información»; `num`, also when low precision is omitted and it is the
   * one that has it (in a mean, when the mean has it: `num` ÷ `den` would give it back).
   */
  num: number | null;
  den: number | null;
  den_total: number | null;
  ee: number | null;
  ee_total: number | null;
  /** Standard error of `num`, in the units counted; `null` in a mean. */
  ee_num: number | null;
  /** Records of the sample behind `den`: how much data the figure rests on; `null` in a gap. */
  casos: number | null;
  /** Those behind `den_total`. */
  casos_total: number | null;
  /** Those behind `num`; `null` in a mean, where they are `casos`. */
  casos_num: number | null;
  /**
   * The figure: a share from 0 to 1 (proportion, distribution), a mean, or a ratio already per 100
   * or per 1000, like its `ee`, `li` and `ls`. The others are `null`.
   */
  proporcion: number | null;
  promedio: number | null;
  razon: number | null;
  /** Coefficient of variation, 90% interval, precision and its reason (`final-step.ts`). */
  cv: number | null;
  li: number | null;
  ls: number | null;
  precision: Precision | null;
  motivo: string | null;
  /** The same over the whole population (`den_total`), only in a proportion. */
  proporcion_total: number | null;
  cv_total: number | null;
  li_total: number | null;
  ls_total: number | null;
  precision_total: Precision | null;
  motivo_total: string | null;
  /** The same of the count `num`; `null` in a mean. */
  cv_num: number | null;
  li_num: number | null;
  ls_num: number | null;
  precision_num: Precision | null;
  motivo_num: string | null;
  /** Only in a gap, where every figure is here and the columns above are `null`. */
  brecha: GapRow | null;
  /** The row of the whole file ("Todo el país"; here, the place in `metadata.total`). */
  es_total: boolean;
}

export type Base = 'own' | 'total';

export interface TemplateWarning {
  code: string;
  message: string;
  /** Only true of this base of a proportion; absent when it is true of every view. */
  base?: Base;
}

export interface TemplateResult {
  template: { id: string; version: number; contract: string; name: string };
  source: { title: string; design: string; unitPlural: string };
  /** The edition the figures are about. */
  edition: TemplateEdition;
  inputs: {
    variable: string | null;
    conditions: ConditionInput[];
    measure: string | null;
    group: string | null;
    breakdowns: string[];
    missing: MissingChoice | null;
    lowPrecision: LowPrecisionChoice;
    /** Only in a ratio: its parts, also those of one with a name. */
    ratio: {
      preset: string | null;
      numerator: ConditionInput[];
      denominator: ConditionInput[];
      criterion: string | null;
      multiplier: Multiplier;
    } | null;
    /** Only in the combinations: their conditions, also those of a set with a name. */
    combination: { preset: string | null; conditions: ConditionInput[]; criterion: string | null } | null;
    /** Only in a gap: its parts, also those of one with a name. */
    gap: {
      preset: string | null;
      conditions: ConditionInput[];
      measure: string | null;
      mode: GapMode;
      compare: GapComparison | null;
      criterion: string | null;
    } | null;
  };
  /** Which result columns are what, so a chart can be built without reading the template. */
  dimensions: {
    group: { column: 'nombre' | 'grupo'; codeColumn: 'cve' | 'grupo_codigo'; label: string; role: string } | null;
    /** `conditions`: only in the combinations, one per digit of `corte_codigo` ("101"). */
    series: {
      column: 'criterio' | 'corte';
      codeColumn: 'criterio' | 'corte_codigo';
      label: string;
      conditions?: string[];
    } | null;
    breakdowns: { column: string; label: string; categories: { code: string; label: string }[] }[];
  };
  value: {
    /** `gap`: a difference, in points of a proportion or in the unit of a mean (`of`). */
    kind: 'proportion' | 'mean' | 'ratio' | 'gap';
    of?: 'proportion' | 'mean';
    label: string;
    unit: string | null;
    /** A figure to compare with, in the scale of the figures: as many men as women. */
    reference?: { value: number; label: string };
  };
  bases: { id: Base | 'both'; label: string; note: string; description: string }[] | null;
  texts: {
    title: string;
    question: string;
    note: string;
    missing: string | null;
    /**
     * In a ratio and in the combinations: the population, and what the figures say (in a ratio,
     * of any figure, with `{razon}` in its place).
     */
    subtitle?: string;
    reading?: string;
  };
  warnings: TemplateWarning[];
  /**
   * `pair`: the breakdown with two categories that some charts compare side by side. `order`: how
   * the rows start, as in the catalog or from the largest figure.
   */
  charts: ChartOffer & { pair: { column: string; codes: string[] } | null; order: 'catalog' | 'value' };
  rows: ResultRow[];
}

/** A query to run, and how to read its rows. */
export interface PlannedQuery {
  sql: string;
  read(rows: unknown[][]): unknown;
}

/** Leaves names in capitals (a variable without a description, e.g. "HLENGUA") as they are. */
const lowerFirst = (s: string) => (/^.[A-ZÁÉÍÓÚÑ0-9_]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const count = (n: number) => new Intl.NumberFormat('es-MX').format(n);

function bad(code: string, message: string, params?: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, ...(params ? { params } : {}) });
}

/** A group's key: its value, or empty ("no aplica") outside its universe rule. */
function groupKeySql(column: VariableMetadataColumn): string {
  const rule = ruleSql(column);
  return rule ? `CASE WHEN ${rule} THEN ${valueSql(column)} END` : valueSql(column);
}

/** Label of a code of `column`: its category label, "No aplica" for an empty cell, or the code. */
function labelOf(column: VariableMetadataColumn, value: string): string {
  if (value === '') return column.notApplicableLabel ?? 'No aplica';
  return column.categories?.find((c) => c.code === value)?.label ?? value;
}

/** Sort position of a code of `column`: catalog order, then unknown codes, then "no aplica". */
function orderOf(column: VariableMetadataColumn, value: string): number {
  if (value === '') return 1e9;
  const i = column.categories?.findIndex((c) => c.code === value) ?? -1;
  return i >= 0 ? i : 1e6;
}

interface Plan {
  template: TemplateDefinition;
  metadata: VariableMetadata;
  variable: VariableMetadataColumn | null;
  conditions: Condition[];
  measure: VariableMetadataColumn | null;
  ratio: RatioPlan | null;
  /** `variable` is then the one computed from its conditions. */
  combination: CombinationPlan | null;
  gap: GapPlan | null;
  group: VariableMetadataColumn | null;
  breakdowns: VariableMetadataColumn[];
  include: boolean;
  missing: MissingChoice | null;
  lowPrecision: LowPrecisionChoice;
  design: Pick<RatioQuery, 'weight' | 'stratum' | 'psu' | 'certainty'>;
}

function resolveInput(
  spec: InputSpec,
  name: string | undefined | null,
  metadata: VariableMetadata,
): VariableMetadataColumn | null {
  if (name === undefined || name === null || name === '') {
    if (!spec.optional) bad('template_input_required', `Choose a variable for "${spec.name}".`, { input: spec.name });
    return null;
  }
  const column = columnOf(metadata, name);
  if (!column) {
    bad('template_input_unknown', `"${name}" is not a variable this resource describes for the edition.`, {
      input: spec.name,
      variable: name,
    });
  }
  if (!spec.roles.includes(column.role)) {
    bad(
      'template_input_role_mismatch',
      `"${column.label}" cannot be used as "${spec.name}": this template needs a variable with role ${spec.roles.join(' or ')}.`,
      { input: spec.name, variable: name, role: column.role, roles: spec.roles },
    );
  }
  if (overCategoryLimit(spec, column)) {
    const categories = column.categories?.length ?? 0;
    bad(
      'template_too_many_categories',
      `"${column.label}" has ${categories} categories and "${spec.name}" takes at most ${spec.maxCategories}.`,
      { input: spec.name, variable: name, categories, max: spec.maxCategories },
    );
  }
  return column;
}

/** Checks the choices of `request` against the template and the metadata. */
export function planTemplate(request: TemplateRequest, metadata: VariableMetadata | null): Plan {
  const template = findTemplate(request.templateId);
  if (!template) {
    throw new NotFoundException({
      code: 'template_not_found',
      message: `There is no template "${request.templateId}".`,
      params: { templateId: request.templateId },
    });
  }
  if (!metadata) {
    bad(
      'template_no_metadata',
      'This resource has no source metadata from the harmonizer, so no template can use it. Save it again from the harmonizer.',
    );
  }
  const spec = (name: string) => template.inputs.find((i) => i.name === name);

  const conditionColumn = (takes: InputSpec, input: ConditionInput) =>
    // The name alone means "yes", so it needs a yes/no variable; values and ranges do not.
    typeof input === 'string'
      ? resolveInput(takes, input, metadata)!
      : resolveInput({ ...takes, roles: CONDITION_ROLES }, input.variable, metadata)!;
  const checkCount = (name: string, conditions: unknown[]) => {
    const { min, max } = spec(name)!.multiple!;
    if (conditions.length < min || conditions.length > max) {
      bad('template_input_count', `Choose between ${min} and ${max} conditions.`, { input: name, min, max });
    }
  };

  const conditionSpec = spec('conditions');
  let conditions: Condition[] = [];
  if (conditionSpec && !['combinations', 'gap'].includes(template.id)) {
    const resolved = (request.conditions ?? []).map((input) =>
      resolveCondition(input, conditionColumn(conditionSpec, input)));
    // The same condition twice is one, however it was written.
    conditions = [...new Map(resolved.map((c) => [c.id, c])).values()];
    checkCount('conditions', conditions);
  }
  const ratio = template.id === 'ratio'
    ? planRatio(request, metadata, (name, inputs) => {
        checkCount(name, inputs);
        return inputs.map((input) => conditionColumn(spec(name)!, input));
      })
    : null;
  const combination = template.id === 'combinations'
    ? planCombination(request, metadata, (inputs) => {
        checkCount('conditions', inputs);
        return inputs.map((input) =>
          resolveInput(conditionSpec!, typeof input === 'string' ? input : input.variable, metadata)!);
      })
    : null;
  const gap = template.id === 'gap'
    ? planGap(request, metadata, {
        condition: (inputs) => {
          checkCount('conditions', inputs);
          return { input: inputs[0], column: conditionColumn(conditionSpec!, inputs[0]) };
        },
        measure: (name) => resolveInput(spec('measure')!, name, metadata)!,
        compare: (name) => resolveInput(spec('compare')!, name, metadata)!,
      })
    : null;
  const variableSpec = spec('variable');
  const chosen = variableSpec ? resolveInput(variableSpec, request.variable, metadata) : null;
  const variable = combination?.column ?? chosen;
  const measureSpec = spec('measure');
  const measure = measureSpec && !gap ? resolveInput(measureSpec, request.measure, metadata) : null;
  const group = resolveInput({ ...spec('group')!, optional: gap?.mode !== 'reference' }, request.group, metadata);

  const main = [...conditions.map((c) => c.column), chosen, measure, ...(ratio?.columns ?? []), ...(combination?.columns ?? []), ...(gap?.columns ?? [])].filter((c): c is VariableMetadataColumn => c !== null);
  const breakdowns = resolveBreakdowns(
    request.breakdowns ?? [],
    spec('breakdowns')!.roles,
    metadata,
    group ? [...main, group] : main,
  );
  for (const c of [...main, group, ...breakdowns]) {
    const absent = c && rulesOf(c).find((rule) => !metadata.fileColumns.includes(rule.column));
    if (absent) {
      bad(
        'template_universe_variable_missing',
        `The universe of "${c.label}" depends on "${absent.column}", which is not in this resource. Save the harmonized view again with that variable.`,
        { variable: c.name, universeVariable: absent.column },
      );
    }
  }
  if (group && main.some((c) => origin(c) === origin(group))) {
    bad(
      'template_variable_in_two_roles',
      `"${group.label}" is already being measured and cannot also split the result.`,
      { variable: group.name },
    );
  }

  const missing = template.missingInput ? (request.missing ?? 'exclude') : null;
  const include = missing === 'include';
  const series = new Set(
    variable?.categories?.filter((c) => include || !variable.missingCodes?.includes(c.code)).map((c) => c.code),
  );
  checkCells(group, breakdowns, series.size);

  const weight = columnWithRole(metadata, 'weight');
  const stratum = columnWithRole(metadata, 'stratum');
  const psu = columnWithRole(metadata, 'psu');
  if (metadata.design === 'sample' && !weight) {
    bad('template_factor_required', 'This source is a sample and has no expansion factor declared.');
  }
  const sample = metadata.design === 'sample';
  const withDesign = sample && stratum !== null && psu !== null;

  return {
    template,
    metadata,
    variable,
    conditions,
    measure,
    ratio,
    combination,
    gap,
    group,
    breakdowns,
    include,
    missing,
    lowPrecision: request.lowPrecision ?? 'mark',
    design: {
      weight: sample ? quoteIdent(weight!.name) : null,
      stratum: withDesign ? quoteIdent(stratum!.name) : null,
      psu: withDesign ? quoteIdent(psu!.name) : null,
      // Strata enumerated completely add nothing to the variance (`standard-error.ts`, rule 7).
      certainty:
        withDesign && metadata.certainty
          ? `CAST(${quoteIdent(metadata.certainty.column)} AS VARCHAR) IN (${metadata.certainty.codes.map(lit).join(', ')})`
          : null,
    },
  };
}

/** The ratio queries of a plan, each with the domain sets it needs (by group, and the total). */
interface RatioSet {
  id: string;
  /** The breakdowns it is split by; the others are «Todos». */
  split: VariableMetadataColumn[];
  byGroup: RatioQuery | null;
  total: RatioQuery;
}

function ratioSets(plan: Plan): RatioSet[] {
  return combinations(plan.breakdowns).flatMap((split) => ratioSetsOf(plan, split));
}

/** The keys of a domain are the group (in `byGroup`) and the breakdowns of `split`. */
function ratioSetsOf(plan: Plan, split: VariableMetadataColumn[]): RatioSet[] {
  const groupKey = plan.group ? [groupKeySql(plan.group)] : [];
  const splitKeys = split.map(groupKeySql);
  const both = (
    id: string,
    q: Omit<RatioQuery, 'keys' | 'weight' | 'stratum' | 'psu' | 'certainty'>,
  ) => ({
    id,
    split,
    byGroup: plan.group ? { ...plan.design, ...q, keys: [...groupKey, ...splitKeys] } : null,
    total: { ...plan.design, ...q, keys: splitKeys },
  });

  if (plan.template.id === 'proportion') {
    return plan.conditions.flatMap((c) => {
      const y = conditionMetSql(c);
      const den = estimateBaseSql([c.column], plan.include);
      return [
        both(`own:${c.id}`, { source: 'data', y, x: den, cases: den }),
        // The count does not depend on the universe, so its error comes with the whole population.
        both(`total:${c.id}`, { source: 'data', y, x: 'true', cases: 'true', total: true }),
      ];
    });
  }
  if (plan.ratio) return [both('ratio', { source: 'data', ...ratioSql(plan.ratio, plan.include) })];
  const m = plan.measure!;
  const valid = `${inUniverse(m)}${notMissing(m, false)}`;
  return [
    both('mean', {
      source: 'data',
      y: `CASE WHEN ${valid} THEN CAST(${quoteIdent(m.name)} AS DOUBLE) ELSE 0 END`,
      x: valid,
      cases: valid,
    }),
  ];
}

/** The variables a plan estimates with (not the ones it is split by). */
function estimated(plan: Plan): VariableMetadataColumn[] {
  const parts = plan.combination ?? plan.gap;
  if (parts) return parts.columns;
  return [plan.variable, plan.measure, ...conditionColumns(plan), ...(plan.ratio?.columns ?? [])].filter((c) => c !== null);
}

/** The variables of the conditions, each once: two age ranges are one variable. */
function conditionColumns(plan: Plan): VariableMetadataColumn[] {
  return [...new Set(plan.conditions.map((c) => c.column))];
}

/**
 * The places without information, when the group is a place and the edition declares which had no
 * enough sample: one row per group whose records all have one of those codes, with whether each
 * variable of the estimate has no valid answer there. `null`: there is nothing to look for.
 */
function noInformationSql(plan: Plan): string | null {
  const { certainty } = plan.metadata;
  if (plan.group?.role !== 'geographic' || !certainty?.insufficientCodes?.length) return null;
  const key = `COALESCE(CAST(${groupKeySql(plan.group)} AS VARCHAR), '')`;
  const insufficient = `CAST(${quoteIdent(certainty.column)} AS VARCHAR) IN (${certainty.insufficientCodes.map(lit).join(', ')})`;
  const empty = estimated(plan).map(
    (c) => `COUNT(*) FILTER (WHERE ${valueSql(c)} IS NOT NULL${notMissing(c, false)}) = 0`,
  );
  return `SELECT ${[key, ...empty].join(', ')} FROM data
    WHERE ${key} IN (SELECT ${key} FROM data GROUP BY 1 HAVING BOOL_AND(COALESCE(${insufficient}, false)))
    GROUP BY 1`;
}

/** Names of the variables without answers, by group code. */
type NoInformation = Map<string, Set<string>>;

/** The queries to run for a plan, in order (`AnalysisService.runInternalQueries`). */
export function planQueries(plan: Plan): { sets: RatioSet[]; queries: PlannedQuery[] } {
  const planned = estimateQueries(plan);
  const sql = noInformationSql(plan);
  if (sql) {
    const names = estimated(plan).map((c) => c.name);
    planned.queries.push({
      sql,
      read: (rows): NoInformation =>
        new Map(rows.map(([key, ...empty]) => [String(key), new Set(names.filter((_, i) => empty[i] === true))])),
    });
  }
  return planned;
}

const checkedCriterion = ({ ratio, combination, gap }: Plan) => ratio ?? combination ?? gap?.checked ?? { criterion: null, fileCriterion: null };

/** Compares the criterion of the analysis with that column of the file, when it brings it. */
function disagreementQueries(plan: Plan): PlannedQuery[] {
  const { criterion, fileCriterion } = checkedCriterion(plan);
  return criterion && fileCriterion
    ? [{ sql: fileCriterionSql(criterion, fileCriterion), read: (rows) => Number(rows[0]?.[0] ?? 0) }]
    : [];
}

/** One query per combination of breakdowns, with the breakdowns it leaves out as «Todos» (`null`). */
function gapQueries(plan: Plan, gap: GapPlan): PlannedQuery[] {
  const sql = gapSql(gap, plan.group, plan.include);
  const groups = plan.group ? [plan.group] : [];
  return combinations(plan.breakdowns).map((split) => {
    const query: GapQuery = { ...plan.design, ...sql, keys: [...groups, ...split].map(groupKeySql), grouped: plan.group !== null };
    return {
      sql: gapEstimatesSql(query),
      read: (rows) =>
        readGapEstimates(query, rows).map((estimate) => ({
          ...estimate,
          keys: [
            ...estimate.keys.slice(0, groups.length),
            ...plan.breakdowns.map((c) => (split.includes(c) ? estimate.keys[groups.length + split.indexOf(c)] : null)),
          ],
        })),
    };
  });
}

function estimateQueries(plan: Plan): { sets: RatioSet[]; queries: PlannedQuery[] } {
  if (plan.gap) {
    return {
      sets: [],
      queries: [
        { sql: gapMissingSql(plan.gap, plan.group), read: (rows) => (rows[0] ?? [0, 0]).map(Number) },
        ...disagreementQueries(plan),
        ...gapQueries(plan, plan.gap),
      ],
    };
  }
  if (plan.combination) {
    const domains = plan.group ? [plan.group, ...plan.breakdowns] : plan.breakdowns;
    const { each, any, missing } = combinationCategories(plan.combination, plan.include);
    const queries = [each, any].map((category): PlannedQuery => ({
      sql: distributionEstimatesSql({
        ...plan.design,
        keys: domains.map(groupKeySql),
        breakdownCount: plan.breakdowns.length,
        category,
        missing,
      }),
      read: (rows) => readDistribution(plan, domains, rows),
    }));
    return { sets: [], queries: [...queries, ...disagreementQueries(plan)] };
  }
  if (plan.template.id === 'distribution') {
    const v = plan.variable!;
    const domains = plan.group ? [plan.group, ...plan.breakdowns] : plan.breakdowns;
    const missing = isMissingSql(v);
    const category = plan.include && v.missingCodes?.length
      ? `CASE WHEN ${missing} THEN ${jsTrimNullableSql(codeSql(v))} ELSE ${codeSql(v)} END`
      : codeSql(v);
    const query: PlannedQuery = {
      sql: distributionEstimatesSql({
        ...plan.design,
        keys: domains.map(groupKeySql),
        breakdownCount: plan.breakdowns.length,
        category: `CASE WHEN ${inUniverse(v)}${notMissing(v, plan.include)} THEN ${category} END`,
        missing,
      }),
      read: (rows) => readDistribution(plan, domains, rows),
    };
    return { sets: [], queries: [query] };
  }

  const queries: PlannedQuery[] = [];
  const sets = ratioSets(plan);
  for (const set of sets) {
    for (const q of [set.byGroup, set.total]) {
      if (q) queries.push({ sql: ratioEstimatesSql(q), read: (rows) => readRatioEstimates(q, rows) });
    }
  }
  for (const c of conditionColumns(plan)) {
    const missing = conditionMissingSql(c);
    queries.push({
      sql: missing === 'false' ? 'SELECT 0' : `SELECT COUNT(*) FILTER (WHERE ${missing}) FROM data`,
      read: (rows) => Number(rows[0]?.[0] ?? 0),
    });
  }
  // A mean with a universe rule: the records inside it, to say how many had no value.
  const meanRule = plan.template.id === 'weighted_mean' ? ruleSql(plan.measure!) : null;
  if (meanRule) {
    queries.push({
      sql: `SELECT (count(*) FILTER (WHERE ${meanRule}))::INTEGER FROM data`,
      read: (rows) => Number(rows[0]?.[0] ?? 0),
    });
  }
  if (plan.ratio) {
    queries.push(
      { sql: ratioMissingSql(plan.ratio), read: (rows) => Number(rows[0]?.[0] ?? 0) },
      ...disagreementQueries(plan),
    );
  }
  return { sets, queries };
}

/** One estimate with what its domain keys mean. */
interface Figure {
  estimate: Pick<RatioEstimate, 'y' | 'x' | 'cases' | 'se' | 'casesY' | 'seY'> & { rows?: number };
  groupCode: string | null;
  desagregaciones: Record<string, string | null>;
  /** The category of a distribution. */
  category: string;
}

function figure(plan: Plan, split: VariableMetadataColumn[], estimate: RatioEstimate, grouped: boolean): Figure {
  const start = grouped ? 1 : 0;
  return {
    estimate,
    groupCode: grouped ? estimate.keys[0] : null,
    desagregaciones: Object.fromEntries(
      plan.breakdowns.map((c) => {
        const i = split.indexOf(c);
        return [c.name, i < 0 ? null : estimate.keys[start + i]];
      }),
    ),
    category: '',
  };
}

interface DistributionAnswer {
  figures: Figure[];
  missingCount: number;
  missingDesign: boolean;
}

function readDistribution(plan: Plan, domains: VariableMetadataColumn[], rows: unknown[][]): DistributionAnswer {
  const summaryWidth = 3 + plan.breakdowns.length;
  const [cells, missingCount, ...levels] = rows[0].slice(0, summaryWidth - 1);
  const cellCount = Number(cells);
  if (plan.breakdowns.length && cellCount > 0) {
    checkCellCount(cellCount);
    plan.breakdowns.forEach((c, i) => checkBreakdownCategories(c, Number(levels[i])));
  }
  const groupKeys = plan.group ? 1 : 0;
  const figures: Figure[] = [];
  for (const row of rows) {
    const [mask, ...values] = row.slice(summaryWidth);
    if (mask === null) continue;
    const rollupMask = Number(mask);
    const keys = domains.map((_, i) =>
      rollupMask & (1 << (domains.length - i - 1)) ? null : String(values[i]),
    );
    const [category, y, x, cases, se, casesY, seY] = values.slice(domains.length);
    figures.push({
      estimate: {
        y: Number(y),
        x: Number(x),
        cases: Number(cases),
        se: se === null ? null : Number(se),
        casesY: Number(casesY),
        seY: seY === null ? null : Number(seY),
      },
      groupCode: groupKeys ? keys[0] : null,
      desagregaciones: Object.fromEntries(plan.breakdowns.map((c, i) => [c.name, keys[i + groupKeys]])),
      category: String(category),
    });
  }
  return {
    figures,
    missingCount: Number(missingCount),
    missingDesign: cellCount > 0 && rows[0][summaryWidth - 1] === true,
  };
}

/**
 * The two rows that sum combinations, in every domain: «cumple todas» is the combination of only
 * "yes", again; «cumple al menos una», its own reading. One nobody in the file meets is not among
 * the figures: it is 0, with the error the others of its domain can have.
 */
function derivedFigures({ conditions }: CombinationPlan, each: Figure[], any: Figure[]): Figure[] {
  const domainOf = (f: Figure) => JSON.stringify([f.groupCode, Object.values(f.desagregaciones)]);
  const byDomain = (figures: Figure[]) => new Map(figures.map((f) => [domainOf(f), f]));
  const only = '1'.repeat(conditions.length);
  const found: Record<string, Map<string, Figure>> = { [ANY]: byDomain(any.filter((f) => f.category === ANY)), [ALL]: byDomain(each.filter((f) => f.category === only)) };
  const none = ({ estimate: e }: Figure): Figure['estimate'] => ({
    y: 0, x: e.x, cases: e.cases, se: e.se === null ? null : 0, casesY: 0, seY: e.seY === null ? null : 0,
  });
  return [...byDomain(each)].flatMap(([domain, figure]) =>
    [ANY, ALL].map((category) => ({
      ...figure,
      category,
      estimate: found[category].get(domain)?.estimate ?? none(figure),
    })));
}

/** Turns the answers of `planQueries(plan)` (in the same order) into the result. */
export function assembleResult(plan: Plan, allAnswers: unknown[]): TemplateResult {
  const { metadata, group, template } = plan;
  const looked = noInformationSql(plan) !== null;
  const noInformation: NoInformation = looked ? (allAnswers.at(-1) as NoInformation) : new Map();
  const answers = looked ? allAnswers.slice(0, -1) : allAnswers;
  const estimates = new Map<string, Figure[]>();
  let missingDesign = false;
  let missingCounts: number[];
  let gaps: GapEstimate[] = [];
  if (plan.gap) {
    // Against the total, the «No especificado» of the group that are left out are not a category.
    const left = plan.gap.mode === 'reference' && !plan.include ? (group?.missingCodes ?? []) : [];
    const first = answers.length - combinations(plan.breakdowns).length;
    gaps = (answers.slice(first) as GapEstimate[][]).flat().filter((g) => !left.includes(g.keys[0] ?? ''));
    missingDesign = gaps.some((g) => g.missingDesign);
    if (plan.breakdowns.length > 0) checkCellCount(gaps.length);
    plan.breakdowns.forEach((c, i) => {
      const codes = new Set(gaps.map((g) => g.keys[(group ? 1 : 0) + i]));
      checkBreakdownCategories(c, [...codes].filter((code) => code).length);
    });
    missingCounts = [...(answers[0] as number[]), ...(answers.slice(1, first) as number[])];
  } else if (template.id === 'distribution') {
    const distribution = answers[0] as DistributionAnswer;
    estimates.set('distribution', distribution.figures);
    missingDesign = distribution.missingDesign;
    missingCounts = [distribution.missingCount];
  } else if (plan.combination) {
    const [each, any] = answers as DistributionAnswer[];
    estimates.set('distribution', [...each.figures, ...derivedFigures(plan.combination, each.figures, any.figures)]);
    missingDesign = each.missingDesign;
    missingCounts = [each.missingCount, ...(answers.slice(2) as number[])];
  } else {
    let i = 0;
    for (const set of ratioSets(plan)) {
      const byGroup = set.byGroup ? (answers[i++] as RatioEstimate[]) : [];
      const total = answers[i++] as RatioEstimate[];
      const figures = estimates.get(set.id) ?? [];
      figures.push(...byGroup.map((e) => figure(plan, set.split, e, true)), ...total.map((e) => figure(plan, set.split, e, false)));
      missingDesign ||= [...byGroup, ...total].some((e) => e.missingDesign);
      if (plan.breakdowns.length > 0) checkCellCount(figures.length);
      estimates.set(set.id, figures);
    }
    for (const c of plan.breakdowns) {
      const codes = new Set([...estimates.values()].flatMap((figures) => figures.map((f) => f.desagregaciones[c.name])));
      codes.delete(null);
      codes.delete('');
      checkBreakdownCategories(c, codes.size);
    }
    missingCounts = answers.slice(i) as number[];
  }

  const geographic = group?.role === 'geographic';
  const place = (groupCode: string | null) =>
    group && geographic && groupCode !== null
      ? { nivel: group.geoLevel ?? lowerFirst(group.label), cve: groupCode, nombre: labelOf(group, groupCode) }
      : { nivel: metadata.total.level, cve: metadata.total.code, nombre: metadata.total.label };
  const groupColumns = (groupCode: string | null) =>
    group && !geographic
      ? groupCode === null
        ? { grupo_codigo: null, grupo: 'Todos' }
        : { grupo_codigo: groupCode, grupo: labelOf(group, groupCode) }
      : { grupo_codigo: null, grupo: null };
  const base = { fuente: metadata.source, edicion: metadata.edition, fila: null, brecha: null };
  const groupOrder = (row: ResultRow) =>
    row.es_total ? 2e9 : group ? orderOf(group, geographic ? row.cve : (row.grupo_codigo ?? '')) : 0;
  // «Todos» first, then the categories in catalog order.
  const breakdownOrder = (a: ResultRow, b: ResultRow) => {
    for (const c of plan.breakdowns) {
      const at = (r: ResultRow) => {
        const value = r.desagregaciones[c.name];
        return value === null ? -1 : orderOf(c, value);
      };
      if (at(a) !== at(b)) return at(a) - at(b);
    }
    return 0;
  };
  const byRow = (a: ResultRow, b: ResultRow) => groupOrder(a) - groupOrder(b) || breakdownOrder(a, b);

  const noDesign: NoDesign | null =
    metadata.design !== 'sample' ? null : plan.design.stratum === null ? 'undeclared' : missingDesign ? 'incomplete' : null;
  /** The columns of a row that come from its estimate, through the final step. */
  const figures = (
    columns: VariableMetadataColumn[],
    groupCode: string | null,
    e: Figure['estimate'],
    whole?: Figure['estimate'],
  ) => {
    const unknown = groupCode !== null && columns.some((c) => noInformation.get(groupCode)?.has(c.name));
    const kind = figureKind(plan);
    const shared = { noDesign, noInformation: unknown, bounded: plan.ratio?.preset?.bounded };
    const scaled = (value: number | null) => (value === null ? null : value * (plan.ratio?.multiplier ?? 1));
    const step = (input: FinalStepInput) =>
      plan.lowPrecision === 'omit' ? omitLowPrecision(finalStep(input)) : finalStep(input);
    const own = step({ kind, num: e.y, den: e.x, se: e.se, cases: e.cases, ...shared });
    const total = whole
      ? step({ kind, num: whole.y, den: whole.x, se: whole.se, cases: whole.cases, ...shared })
      : null;
    // The count comes with the whole population in a proportion, and with its category otherwise.
    const counted = whole ?? e;
    const number = counted.casesY === undefined
      ? null
      : step({ kind: 'count', num: counted.y, den: 0, se: counted.seY ?? null, cases: counted.casesY, ...shared });
    return {
      num: unknown || (number ? number.value === null : own.precision === 'baja' && own.value === null) ? null : e.y,
      den: unknown ? null : e.x,
      den_total: unknown ? null : (whole?.x ?? null),
      ee: scaled(own.se),
      ee_total: total?.se ?? null,
      ee_num: number?.se ?? null,
      casos: e.cases,
      casos_total: whole?.cases ?? null,
      casos_num: counted.casesY ?? null,
      proporcion: kind === 'proportion' ? own.value : null,
      promedio: kind === 'mean' ? own.value : null,
      razon: kind === 'ratio' ? scaled(own.value) : null,
      cv: own.cv,
      li: scaled(own.li),
      ls: scaled(own.ls),
      precision: own.precision,
      motivo: own.motivo,
      proporcion_total: total?.value ?? null,
      cv_total: total?.cv ?? null,
      li_total: total?.li ?? null,
      ls_total: total?.ls ?? null,
      precision_total: total?.precision ?? null,
      motivo_total: total?.motivo ?? null,
      cv_num: number?.cv ?? null,
      li_num: number?.li ?? null,
      ls_num: number?.ls ?? null,
      precision_num: number?.precision ?? null,
      motivo_num: number?.motivo ?? null,
    };
  };

  let rows: ResultRow[] = [];
  let indicator: string;
  // Records of the whole file left out of a mean for having no value of the measure.
  let meanExcluded = 0;
  if (template.id === 'proportion') {
    indicator = plan.conditions.map((c) => c.label).join(' y ');
    for (const condition of plan.conditions) {
      const { id, column: c, label: positive } = condition;
      const own = estimates.get(`own:${id}`)!;
      const total = estimates.get(`total:${id}`)!;
      // Preserve established labels unless another condition makes the wording ambiguous.
      const ambiguous = metadata.columns.some((other) => other.name !== c.name && other.role === c.role &&
        (other.positiveLabel ?? other.label) === positive);
      const sameLabel = ambiguous && metadata.columns.some((other) => other.name !== c.name && other.label === c.label);
      const label = `${c.label}${sameLabel ? ` (${c.name})` : ''}`;
      // Two conditions the user called the same are told apart by their id.
      const repeated = plan.conditions.some((other) =>
        other.id !== id && other.label === positive && (other.column === c || !ambiguous));
      const criterio = `${ambiguous ? `${label}: ${positive}` : positive}${repeated ? ` (${id})` : ''}, ${c.universe ?? 'toda la población'}`;
      const build = ({ estimate: o, groupCode, desagregaciones }: Figure, t: Figure['estimate'] | undefined): ResultRow => ({
        ...base,
        indicador: indicator,
        criterio,
        ...place(groupCode),
        ...groupColumns(groupCode),
        corte_codigo: id,
        corte: null,
        desagregaciones,
        ...figures([c], groupCode, o, t),
        es_total: groupCode === null,
      });
      const keyOf = (e: Figure) => JSON.stringify([e.groupCode, Object.values(e.desagregaciones)]);
      const totalsByKey = new Map(total.map((t) => [keyOf(t), t.estimate]));
      rows.push(...own.map((o) => build(o, totalsByKey.get(keyOf(o)))).sort(byRow));
    }
  } else if (template.id === 'weighted_mean') {
    const m = plan.measure!;
    indicator = `${m.label} promedio${m.unit ? ` (${m.unit})` : ''}`;
    const means = estimates.get('mean')!;
    const whole = means.find((e) => e.groupCode === null && Object.values(e.desagregaciones).every((v) => v === null));
    // With a universe rule, only the records inside it that have no value are "left out".
    const inRule = ruleSql(m) ? (missingCounts[0] ?? whole?.estimate.rows ?? 0) : (whole?.estimate.rows ?? 0);
    meanExcluded = inRule - (whole?.estimate.cases ?? 0);
    const build = ({ estimate: e, groupCode, desagregaciones }: Figure): ResultRow => ({
      ...base,
      indicador: indicator,
      criterio: null,
      ...place(groupCode),
      ...groupColumns(groupCode),
      corte_codigo: null,
      corte: null,
      desagregaciones,
      ...figures([m], groupCode, e),
      es_total: groupCode === null,
    });
    rows = means.map(build).sort(byRow);
  } else if (plan.gap) {
    const { gap } = plan;
    indicator = gap.indicator;
    const criterio = gapPopulation(gap);
    const reference = gap.mode === 'reference';
    const kind = gap.measure ? 'mean' : 'proportion';
    const total = geographic ? metadata.total.label : 'Total';
    rows = gaps
      .map((g): ResultRow => {
        const groupCode = group ? g.keys[0] : null;
        const unknown = groupCode !== null && gap.columns.some((c) => noInformation.get(groupCode)?.has(c.name));
        const side = (label: string, e: GapEstimate['a']) => {
          const step = finalStep({ kind, num: e.y, den: e.x, se: e.se, cases: e.cases, noDesign, noInformation: unknown });
          const shown = plan.lowPrecision === 'omit' ? omitLowPrecision(step) : step;
          const omitted = shown.value === null && shown.precision === 'baja';
          const { value, se, ...rest } = shown;
          return {
            nombre: label, num: unknown || omitted ? null : e.y, den: unknown ? null : e.x,
            ee: se, casos: e.cases, cifra: value, ...rest,
          };
        };
        const a = side(reference ? labelOf(group!, groupCode!) : gap.a!.label, g.a);
        const b = side(reference ? total : gap.b!.label, g.b);
        const omitted = [a, b].some((s) => s.cifra === null && s.precision === 'baja');
        return {
          ...base,
          ...NO_FIGURES,
          indicador: indicator,
          criterio,
          ...place(groupCode),
          ...groupColumns(groupCode),
          corte_codigo: null,
          corte: null,
          desagregaciones: Object.fromEntries(plan.breakdowns.map((c, i) => [c.name, g.keys[(group ? 1 : 0) + i]])),
          brecha: {
            a,
            b,
            ...differenceStep({
              a: a.cifra, b: b.cifra, se: g.seDifference, seLog: g.seLogRatio, noDesign, noInformation: unknown, omitted,
            }),
          },
          es_total: groupCode === null,
        };
      })
      .sort(byRow);
  } else if (plan.ratio) {
    const { ratio } = plan;
    indicator = ratio.name;
    const criterio = ratioPopulation(ratio);
    const build = ({ estimate: e, groupCode, desagregaciones }: Figure): ResultRow => ({
      ...base,
      indicador: indicator,
      criterio,
      ...place(groupCode),
      ...groupColumns(groupCode),
      corte_codigo: null,
      corte: null,
      desagregaciones,
      ...figures(ratio.columns, groupCode, e),
      es_total: groupCode === null,
    });
    rows = estimates.get('ratio')!.map(build).sort(byRow);
  } else {
    const v = plan.variable!;
    indicator = `${v.label}, ${v.universe ?? 'toda la población'}`;
    const { combination } = plan;
    const build = ({ estimate: e, groupCode, desagregaciones, category }: Figure): ResultRow => ({
      ...base,
      indicador: combination ? v.label : indicator,
      criterio: combination ? combinationPopulation(combination) : null,
      ...place(groupCode),
      ...groupColumns(groupCode),
      ...(combination ? { fila: DERIVED.includes(category) ? 'derivada' : 'combinación' } : {}),
      corte_codigo: category,
      corte: labelOf(v, category),
      desagregaciones,
      ...figures(estimated(plan), groupCode, e),
      es_total: groupCode === null,
    });
    rows = estimates
      .get('distribution')!
      .map(build)
      // A group with nobody in the universe of the variable has no distribution; a place without
      // information keeps its rows, to say so.
      .filter((r) => r.den === null || r.den > 0)
      .sort(
        (a, b) =>
          groupOrder(a) - groupOrder(b) ||
          a.cve.localeCompare(b.cve) ||
          (a.grupo_codigo ?? '').localeCompare(b.grupo_codigo ?? '') ||
          breakdownOrder(a, b) ||
          orderOf(v, a.corte_codigo!) - orderOf(v, b.corte_codigo!),
      );
  }

  return {
    template: { id: template.id, version: template.version, contract: template.contract, name: template.name },
    source: { title: metadata.title, design: metadata.design, unitPlural: metadata.unitPlural },
    edition: metadata.editionInfo,
    inputs: {
      variable: plan.combination ? null : (plan.variable?.name ?? null),
      conditions: plan.conditions.map((c) => c.input),
      measure: plan.measure?.name ?? null,
      group: group?.name ?? null,
      breakdowns: plan.breakdowns.map((c) => c.name),
      missing: plan.missing,
      lowPrecision: plan.lowPrecision,
      ratio: plan.ratio && {
        preset: plan.ratio.preset?.id ?? null,
        numerator: plan.ratio.numerator.conditions.map((c) => c.input),
        denominator: plan.ratio.denominator.conditions.map((c) => c.input),
        criterion: plan.ratio.criterion?.id ?? null,
        multiplier: plan.ratio.multiplier,
      },
      combination: plan.combination && {
        preset: plan.combination.preset?.id ?? null,
        conditions: plan.combination.conditions.map((c) => c.input),
        criterion: plan.combination.criterion?.id ?? null,
      },
      gap: plan.gap && {
        preset: plan.gap.preset?.id ?? null,
        conditions: plan.gap.condition ? [plan.gap.condition.input] : [],
        measure: plan.gap.measure?.name ?? null,
        mode: plan.gap.mode,
        compare: plan.gap.compare,
        criterion: plan.gap.criterion?.id ?? null,
      },
    },
    dimensions: {
      group: group
        ? {
            column: geographic ? 'nombre' : 'grupo',
            codeColumn: geographic ? 'cve' : 'grupo_codigo',
            label: group.label,
            role: group.role,
          }
        : null,
      series:
        template.id === 'proportion'
          ? { column: 'criterio', codeColumn: 'corte_codigo', label: 'Condición' }
          : plan.variable
            ? {
                column: 'corte',
                codeColumn: 'corte_codigo',
                label: plan.combination ? 'Combinación' : plan.variable.label,
                ...(plan.combination ? { conditions: plan.combination.conditions.map((c) => upperFirst(shortLabel(c))) } : {}),
              }
            : null,
      breakdowns: plan.breakdowns.map((c) => ({
        column: c.name,
        label: c.label,
        categories: [...new Set(rows.map((r) => r.desagregaciones[c.name]))]
          .filter((value) => value !== null)
          .sort((a, b) => orderOf(c, a) - orderOf(c, b))
          .map((value) => ({ code: value, label: labelOf(c, value) })),
      })),
    },
    value: valueOf(plan),
    bases: template.id === 'proportion' ? proportionBases(plan) : null,
    texts: texts(plan, indicator, missingCounts, meanExcluded, rows),
    warnings: warnings(plan, rows, missingDesign, plan.gap ? (missingCounts[2] ?? 0) : plan.ratio || plan.combination ? (missingCounts[1] ?? 0) : 0),
    charts: charts(plan, rows),
    rows,
  };
}

/** The columns of a row with one figure, in a row of a gap. */
const NO_FIGURES = {
  num: null, den: null, den_total: null, ee: null, ee_total: null, ee_num: null,
  casos: null, casos_total: null, casos_num: null, proporcion: null, promedio: null, razon: null,
  cv: null, li: null, ls: null, precision: null, motivo: null,
  proporcion_total: null, cv_total: null, li_total: null, ls_total: null, precision_total: null, motivo_total: null,
  cv_num: null, li_num: null, ls_num: null, precision_num: null, motivo_num: null,
} satisfies Partial<ResultRow>;

function figureKind(plan: Plan): 'proportion' | 'mean' | 'ratio' {
  return plan.ratio ? 'ratio' : plan.template.id === 'weighted_mean' ? 'mean' : 'proportion';
}

function valueOf(plan: Plan): TemplateResult['value'] {
  const { ratio, measure, gap } = plan;
  if (gap) {
    return gap.measure
      ? { kind: 'gap', of: 'mean', label: 'Diferencia', unit: gap.measure.unit ?? null }
      : { kind: 'gap', of: 'proportion', label: 'Diferencia', unit: 'puntos' };
  }
  if (ratio) {
    const { multiplier, denominator } = ratio;
    return {
      kind: 'ratio',
      label: `Por cada ${multiplier} ${denominator.text}`,
      unit: null,
      ...(ratio.preset?.parity ? { reference: { value: multiplier, label: 'Paridad' } } : {}),
    };
  }
  return measure
    ? { kind: 'mean', label: `${measure.label} promedio`, unit: measure.unit ?? null }
    : { kind: 'proportion', label: 'Porcentaje', unit: null };
}

function methodNote(plan: Plan): string {
  return plan.metadata.design === 'sample'
    ? 'Estimación con factor de expansión.'
    : `Conteo de ${plan.metadata.unitPlural}.`;
}

function proportionBases(plan: Plan): TemplateResult['bases'] {
  const method = methodNote(plan);
  return [
    {
      id: 'own',
      label: 'Universo propio',
      note: `Cada condición sobre su propio universo. ${method}`,
      description:
        'Cada porcentaje se calcula sobre la población a la que se le hizo esa pregunta. Son cifras correctas por separado, pero no se pueden sumar ni comparar como si se refirieran a la misma población.',
    },
    {
      id: 'total',
      label: 'Población total',
      note: `Todas las condiciones sobre la población total. ${method}`,
      description:
        'Todos los porcentajes se calculan sobre la población total para que sean comparables. Las condiciones que sólo se preguntan a una parte de la población aparecen más bajas que sobre su propio universo.',
    },
    {
      id: 'both',
      label: 'Ambas',
      note: `Cada condición sobre su propio universo y sobre la población total. ${method}`,
      description:
        'Cada condición aparece dos veces: sobre su propio universo y sobre la población total. La diferencia entre ambas indica cuánto pesa el universo de la pregunta.',
    },
  ];
}

function texts(
  plan: Plan,
  indicator: string,
  missingCounts: number[],
  meanExcluded: number,
  rows: ResultRow[],
): TemplateResult['texts'] {
  const { metadata, group, template } = plan;
  const people = metadata.unitPlural;
  const inEach = group ? ` en cada ${lowerFirst(group.label)}` : '';
  const crossed = plan.breakdowns.map((c) => lowerFirst(c.label)).join(' y ');
  const byGroup = `${group ? ` por ${lowerFirst(group.label)}` : ''}${crossed ? `, según ${crossed}` : ''}`;
  const sample = metadata.design === 'sample';

  if (plan.ratio) {
    return ratioTexts(plan.ratio, plan.include, missingCounts[0] ?? 0, { byGroup, inEach, method: methodNote(plan) });
  }
  if (plan.combination) {
    const whole = rows.filter((r) => r.es_total && Object.values(r.desagregaciones).every((v) => v === null));
    const share = (code: string) => whole.find((r) => r.corte_codigo === code)?.proporcion ?? null;
    return combinationTexts(plan.combination, plan.include, missingCounts[0] ?? 0, share, {
      people, byGroup, inEach, method: methodNote(plan),
    });
  }
  if (plan.gap) {
    const whole = rows.find((r) => r.es_total && Object.values(r.desagregaciones).every((v) => v === null))?.brecha;
    return gapTexts(plan.gap, plan.include, [missingCounts[0], missingCounts[1]], whole
      ? { a: whole.a.cifra, b: whole.b.cifra, difference: whole.diferencia, withinMargin: whole.cabe_en_margen }
      : null, {
      byGroup,
      inEach,
      group: group?.label ?? null,
      crossed: crossed ? `, según ${crossed}` : '',
      total: group?.role === 'geographic' ? metadata.total.label : 'el total',
      method: methodNote(plan),
      sample,
    });
  }
  if (template.id === 'proportion') {
    const labels = plan.conditions.map((c) => lowerFirst(c.label));
    const missing = missingCounts.reduce((a, b) => a + b, 0);
    const names = conditionColumns(plan).map((c) => lowerFirst(c.label)).join(' y ');
    return {
      title: `${indicator}${byGroup}`,
      question: `¿Qué proporción de las ${people}${inEach} cumple: ${labels.join(', ')}?`,
      note: proportionBases(plan)![0].note,
      missing:
        missing === 0
          ? null
          : plan.include
            ? `Los ${count(missing)} registros con «No especificado» en ${names} cuentan en el total. La proporción se calcula sobre todo el universo de la pregunta, por eso es menor.`
            : `Se excluyen del total ${count(missing)} registros con «No especificado» en ${names}. La proporción se calcula sólo sobre quienes respondieron.`,
    };
  }
  if (template.id === 'weighted_mean') {
    const m = plan.measure!;
    const excluded = meanExcluded;
    // In the data a measure's "not specified" codes are already null: the harmonizer counted them.
    const notSpecified = Math.min(m.missingCount ?? 0, excluded);
    return {
      title: `${m.label} promedio${byGroup}`,
      question: `¿Cuál es el promedio de ${lowerFirst(m.label)} de las ${people}${inEach}?`,
      note: sample
        ? 'Promedio ponderado con factor de expansión, calculado sólo con quienes tienen dato.'
        : 'Promedio calculado sólo con quienes tienen dato.',
      missing:
        excluded > 0
          ? `${
              notSpecified === excluded
                ? `Se excluyen ${count(excluded)} registros con «No especificado» en ${lowerFirst(m.label)}`
                : `Se excluyen ${count(excluded)} registros sin dato de ${lowerFirst(m.label)}${notSpecified > 0 ? `, ${count(notSpecified)} de ellos con «No especificado»` : ''}`
            }. El promedio se calcula sólo con quienes tienen dato.`
          : null,
    };
  }
  const v = plan.variable!;
  const universe = v.universe ?? 'toda la población';
  const missing = missingCounts[0] ?? 0;
  return {
    title: upperFirst(`${people} según ${lowerFirst(v.label)}${byGroup}`),
    question: `¿Cómo se reparten las ${people}${inEach} según ${lowerFirst(v.label)}?`,
    note: `${sample ? 'Estimación con factor de expansión.' : `Conteo de ${people}.`} Porcentaje respecto a ${universe.startsWith('toda') ? '' : 'la '}${universe}.`,
    missing:
      missing === 0
        ? null
        : plan.include
          ? `Se muestra «No especificado» como una categoría más. El porcentaje se calcula sobre todo el universo: ${universe}.`
          : `Se excluyen ${count(missing)} registros con «No especificado». El porcentaje se calcula sólo sobre quienes respondieron, por eso es mayor que si se incluyeran.`,
  };
}

/** The groups of `rows` by name («A, B y C»), or how many when they are more than three. */
function domainNames(plan: Plan, rows: ResultRow[]): string {
  const names = new Set(
    rows.map((r) =>
      [
        plan.group?.role === 'geographic' ? r.nombre : (r.grupo ?? r.nombre),
        ...plan.breakdowns.flatMap((c) => {
          const code = r.desagregaciones[c.name];
          return code === null ? [] : [labelOf(c, code)];
        }),
      ].join(' · '),
    ),
  );
  if (names.size > 3) return `${count(names.size)} grupos`;
  return [...names].map((name) => `«${name}»`).join(', ').replace(/, (?=[^,]*$)/, ' y ');
}

function warnings(
  plan: Plan,
  rows: ResultRow[],
  missingDesign: boolean,
  /** Records where the criterion of the analysis and that column of the file disagree. */
  disagreements: number,
): TemplateWarning[] {
  const out: TemplateWarning[] = [];
  const { metadata, template } = plan;
  const sample = metadata.design === 'sample';
  if (!sample) {
    out.push({ code: 'census_source', message: 'Fuente censal: las cifras no tienen error de muestreo.' });
  } else if (plan.design.stratum === null || missingDesign) {
    out.push({
      code: 'precision_not_available',
      message: 'La fuente no declara estrato y UPM: no se puede calcular la precisión de las cifras.',
    });
  }

  const omit = plan.lowPrecision === 'omit';
  const lowPrecision = (pick: (r: ResultRow) => Precision | null, only?: Base) => {
    const low = rows.filter((r) => pick(r) === 'baja').length;
    if (low === 0) return;
    out.push({
      ...(omit
        ? {
            code: 'low_precision_omitted',
            message: `${low === 1 ? 'Se omitió 1 cifra' : `Se omitieron ${count(low)} cifras`} de precisión baja; la tabla indica cuáles y por qué.`,
          }
        : {
            code: 'low_precision',
            message:
              'Las cifras marcadas tienen precisión baja: en esos grupos la muestra de la fuente es pequeña (coeficiente de variación de 30% o más, o menos de 30 registros en el denominador).',
          }),
      ...(only ? { base: only } : {}),
    });
  };
  const empty = rows.filter((r) => r.den === 0 && (template.id !== 'proportion' || (r.den_total ?? 0) > 0));

  if (plan.combination) out.push(...combinationWarnings(plan.combination));
  const checked = checkedCriterion(plan);
  if (disagreements > 0) {
    out.push({
      code: 'criterion_differs_from_file',
      message: `La columna «${checked.fileCriterion!.name}» del archivo no coincide con el criterio «${checked.criterion!.label}» en ${count(disagreements)} ${disagreements === 1 ? 'registro' : 'registros'}. El análisis usa el criterio que calcula la plataforma.`,
    });
  }

  if (plan.gap) {
    out.push(...gapWarnings(plan, rows));
    lowPrecision((r) => (r.brecha!.a.precision === 'baja' ? 'baja' : r.brecha!.b.precision));
  } else if (template.id === 'proportion') {
    const universes = new Set(plan.conditions.map((c) => c.column.universe ?? 'toda la población'));
    if (universes.size > 1) {
      out.push({
        code: 'different_universes',
        base: 'own',
        message: 'Las condiciones tienen universos distintos: sus porcentajes no son directamente comparables.',
      });
    }
    out.push({ code: 'missing_no_effect', base: 'total', message: 'El botón de no especificados no cambia la cifra con esta base.' });
    if (empty.length > 0) {
      out.push({
        code: 'empty_universe',
        base: 'own',
        message: `En ${domainNames(plan, empty)} nadie pertenece al universo de la condición: la proporción sobre su universo no se puede calcular y la celda queda vacía.`,
      });
    }
    for (const [b, share] of [
      ['own', (r: ResultRow) => r.proporcion],
      ['total', (r: ResultRow) => r.proporcion_total],
    ] as const) {
      if (sample && rows.some((r) => !r.es_total && (share(r) === 0 || share(r) === 1))) {
        out.push({
          code: 'extreme_proportions',
          base: b,
          message: 'En algunos grupos la proporción es 0% o 100%: su error estándar es 0 y su precisión no está definida.',
        });
      }
      lowPrecision((r) => (b === 'own' ? r.precision : r.precision_total), b);
    }
  } else {
    if (template.id === 'weighted_mean' && empty.length > 0) {
      out.push({
        code: 'empty_universe',
        message: `En ${domainNames(plan, empty)} nadie tiene dato de la medida: el promedio no se puede calcular y la celda queda vacía.`,
      });
    }
    if (plan.ratio) {
      out.push(...ratioWarnings(plan.ratio));
      if (empty.length > 0) {
        out.push({
          code: 'empty_universe',
          message: `En ${domainNames(plan, empty)} no hay registros que cumplan la condición del denominador: la razón no se puede calcular y la celda queda vacía.`,
        });
      }
      const undefinedPrecision = rows.filter((r) => r.precision === 'no definida');
      if (undefinedPrecision.length > 0) {
        out.push({
          code: 'precision_undefined',
          message: `En ${domainNames(plan, undefinedPrecision)} el error estándar es 0, porque la razón es 0 o porque todos los registros del grupo están en una sola UPM: su precisión no se puede evaluar.`,
        });
      }
    }
    lowPrecision((r) => r.precision);
  }
  // A count can have low precision when its percentage does not.
  const counts = omit ? rows.filter((r) => r.precision_num === 'baja').length : 0;
  if (counts > 0) {
    out.push({
      code: 'low_precision_counts_omitted',
      message: `${counts === 1 ? 'Se omitió 1 conteo' : `Se omitieron ${count(counts)} conteos`} de precisión baja; la tabla indica cuáles y por qué.`,
    });
  }
  return out;
}

/** What the figures of a gap can hide: the contract says each with the number of rows. */
function gapWarnings(plan: Plan, rows: ResultRow[]): TemplateWarning[] {
  const out: TemplateWarning[] = [];
  const said = (n: number) => (n === 1 ? 'En 1 fila' : `En ${count(n)} filas`);
  const within = rows.filter((r) => r.brecha!.cabe_en_margen).length;
  if (within > 0) {
    out.push({
      code: 'gap_within_margin',
      message: `${said(within)} la diferencia cabe en el margen de error de la muestra: con estos datos no se puede afirmar que un grupo esté por encima del otro. Van en gris.`,
    });
  }
  const zero = rows.filter((r) => r.brecha!.b.cifra === 0 && r.brecha!.diferencia !== null);
  if (zero.length > 0) {
    out.push({
      code: 'gap_without_quotient',
      message: `${said(zero.length)} la cifra de «${plan.gap!.mode === 'reference' ? zero[0].brecha!.b.nombre : plan.gap!.b!.label}» es 0: la diferencia se calcula, pero no cuántas veces es una la otra.`,
    });
  }
  const empty = rows.filter((r) => r.brecha!.estado === 'sin dato');
  if (empty.length > 0) {
    out.push({ code: 'empty_universe', message: `En ${domainNames(plan, empty)} alguno de los dos grupos no tiene registros: no hay brecha.` });
  }
  return out;
}

/** What the bars are of (the group or, without one, the categories) keeps its order when it has one. */
function chartOrder({ group, variable, combination, breakdowns }: Plan): 'catalog' | 'value' {
  if (combination && !group) return 'catalog';
  return ['geographic', 'ordinal'].includes((group ?? variable ?? breakdowns[0])?.role ?? '') ? 'catalog' : 'value';
}

/** What `template-charts.ts` needs to know of a result to say which charts it has. */
function charts(plan: Plan, rows: ResultRow[]): TemplateResult['charts'] {
  const categories = plan.breakdowns.map((c) => ({
    column: c.name,
    codes: [...new Set(rows.map((r) => r.desagregaciones[c.name]))]
      .filter((code) => code !== null)
      .sort((a, b) => orderOf(c, a) - orderOf(c, b)),
    missing: ['', ...(c.missingCodes ?? [])],
  }));
  // «No especificado» and «No aplica» are not one of the two sides.
  const pair = categories
    .map(({ column, codes, missing }) => ({ column, codes: codes.filter((code) => !missing.includes(code)) }))
    .find(({ codes }) => codes.length === 2);
  const withMap = MAP_YEARS.includes(plan.metadata.edition ?? 0);
  const ofStates = (c: { geoLevel?: string } | null | undefined) => withMap && c?.geoLevel === 'entidad';
  const offer = chartsFor(plan.template.id, {
    groups: plan.group ? new Set(rows.filter((r) => !r.es_total).map((r) => r.grupo_codigo ?? r.cve)).size : null,
    breakdowns: categories.map(({ codes }) => codes.length),
    series: plan.combination
      ? plan.combination.conditions.length
      : plan.variable
        ? new Set(rows.map((r) => r.corte_codigo)).size
        : plan.conditions.length,
    pair: pair !== undefined,
    intervals: rows.some((r) => (r.brecha ? r.brecha.li_diferencia : r.li) !== null),
    fiveYearAges: plan.variable?.fiveYearGroups === true,
    twoGroups: plan.gap?.mode === 'pair',
    states: ofStates(plan.group) ? 'group' : ofStates(plan.variable) ? 'variable' : null,
  });
  return { ...offer, pair: pair ?? null, order: chartOrder(plan) };
}

/** Runs a template: plan, queries (through `run`), result. */
export async function runTemplate(
  request: TemplateRequest,
  metadata: VariableMetadata | null,
  /** Runs the queries over the view `data`, keeping only the rows of `filter` (the edition). */
  run: (sql: string[], filter: string | null) => Promise<unknown[][][]>,
): Promise<TemplateResult> {
  const plan = planTemplate(request, metadata);
  const { queries } = planQueries(plan);
  const raw = await run(queries.map((q) => q.sql), plan.metadata.rowFilter);
  return assembleResult(
    plan,
    queries.map((q, i) => q.read(raw[i])),
  );
}
