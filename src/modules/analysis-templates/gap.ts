import { BadRequestException } from '@nestjs/common';
import { codeSql, inUniverse, isMissingSql, lit, notMissing } from './column-sql.js';
import { POPULATION } from './condition-combinations.js';
import {
  conditionMetSql,
  estimateBaseSql,
  resolveCondition,
  type Condition,
  type ConditionInput,
} from './conditions.js';
import {
  availableCriteria,
  CRITERION_IDS,
  fileCriterion,
  universeOf,
  type Criterion,
  type CriterionId,
} from './criteria.js';
import type { GapQuery } from './gap-estimates.js';
import { quoteIdent } from '../analysis/recipe.js';
import { answers, conceptColumn, men, plain, women } from './ratio-presets.js';
import { columnOf, type VariableMetadata, type VariableMetadataColumn } from './template-metadata.js';

/**
 * How different a proportion or a mean is between two groups, with the error of the difference
 * (contract `brecha@1`, ticket 12 of `plantillas_pt2`): what is asked, its SQL and its texts.
 * `template-run.ts` runs it and `gap-estimates.ts` has the query.
 */

/** Two groups between themselves, or each category of the group against the total it is part of. */
export const GAP_MODES = ['pair', 'reference'] as const;
export type GapMode = (typeof GAP_MODES)[number];

/** Two categories of a variable, or who meets a criterion (`si`) and who does not (`no`). */
export interface GapComparison {
  variable?: string;
  criterion?: CriterionId;
  a?: string;
  b?: string;
}

export interface GapRequest {
  preset?: string | null;
  /** What is compared: the share that meets one condition, or the mean of a measure. */
  conditions?: ConditionInput[];
  measure?: string;
  mode?: GapMode;
  /** Only in `pair`. */
  compare?: GapComparison;
  /** Counts only the indigenous population of this definition, before forming the groups. */
  criterion?: CriterionId | null;
}

const COMPARISON_KEYS = new Set(['variable', 'criterion', 'a', 'b']);

/** Whether `value` is written as a comparison; whether the edition has it is `planGap`. */
export function isGapComparison(value: unknown): value is GapComparison {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  if (Object.keys(c).some((k) => !COMPARISON_KEYS.has(k))) return false;
  if ((c.variable === undefined) === (c.criterion === undefined)) return false;
  if (c.criterion !== undefined && !CRITERION_IDS.includes(c.criterion as CriterionId)) return false;
  return [c.variable, c.a, c.b].every((v) => v === undefined || (typeof v === 'string' && v !== '' && v.length <= 500));
}

/** `predefinidas` of the contract: they name concepts, so each edition uses its own columns. */
export interface GapPreset {
  id: string;
  name: string;
  /** What is measured, for the sentences. */
  indicator: string;
  definition: string;
  /** `{a}`, `{b}` and `{diferencia}` are the figures of the whole file; `null` against the total. */
  reading: string | null;
  mode: GapMode;
  conditions: ConditionInput[];
  measure: string | null;
  compare: GapComparison | null;
  criterion: CriterionId | null;
  /** The age its indicator is defined from, when the question is asked to younger people. */
  minimumAge: number | null;
}

interface GapPresetDefinition extends Omit<GapPreset, 'conditions' | 'measure' | 'compare'> {
  /** `null`: this edition lacks a variable of it. */
  parts(metadata: VariableMetadata): Pick<GapPreset, 'conditions' | 'measure' | 'compare'> | null;
}

/** Who cannot read and write, by the label of the category or as the "no" of a yes/no variable. */
function illiterate(metadata: VariableMetadata): ConditionInput[] | null {
  const column = conceptColumn(metadata, 'alfabetismo');
  if (!column || !['category', 'ordinal', 'dichotomous'].includes(column.role)) return null;
  const codes = answers(column).filter((c) =>
    column.role === 'dichotomous' && column.positiveValue !== undefined && !/^no\b/.test(plain(column.positiveLabel ?? ''))
      ? c.code !== column.positiveValue
      : /^no( sabe\b.*)?$/.test(plain(c.label)));
  return codes.length === 1
    ? [{ variable: column.name, valores: [codes[0].code], etiqueta: 'No sabe leer y escribir' }]
    : null;
}

const PRESETS: GapPresetDefinition[] = [
  {
    id: 'analfabetismo_lengua',
    name: 'Analfabetismo: hablantes frente al resto',
    indicator: 'Analfabetismo',
    definition:
      'Población de 15 años y más que no sabe leer y escribir un recado, entre quienes hablan lengua indígena y quienes no.',
    reading:
      'De cada 100 hablantes de lengua indígena de 15 años y más, {a} no saben leer y escribir; de cada 100 que no hablan, {b}: {diferencia} puntos de diferencia.',
    mode: 'pair',
    criterion: null,
    minimumAge: 15,
    parts: (metadata) => {
      const conditions = illiterate(metadata);
      return conditions && { conditions, measure: null, compare: { criterion: 'lengua' } };
    },
  },
  {
    id: 'escolaridad_lengua',
    name: 'Grado promedio de escolaridad: hablantes frente al resto',
    indicator: 'Grado promedio de escolaridad',
    definition: 'Años aprobados en promedio de la población de 15 años y más, hablantes y no hablantes.',
    reading:
      'Hablantes de lengua indígena de 15 años y más: {a} grados en promedio; quienes no hablan: {b}. Son {diferencia} grados de diferencia.',
    mode: 'pair',
    criterion: null,
    minimumAge: 15,
    parts: (metadata) => {
      const column = conceptColumn(metadata, 'escolaridad_acumulada');
      return column?.role === 'measure'
        ? { conditions: [], measure: column.name, compare: { criterion: 'lengua' } }
        : null;
    },
  },
  {
    id: 'analfabetismo_hablantes_sexo',
    name: 'Analfabetismo entre hablantes: mujeres frente a hombres',
    indicator: 'Analfabetismo entre hablantes de lengua indígena',
    definition: 'Analfabetismo de 15 años y más, sólo entre hablantes de lengua indígena, por sexo.',
    reading:
      'Entre hablantes de lengua indígena de 15 años y más, {a} de cada 100 mujeres y {b} de cada 100 hombres no saben leer y escribir: {diferencia} puntos de diferencia.',
    mode: 'pair',
    criterion: 'lengua',
    minimumAge: 15,
    parts: (metadata) => {
      const conditions = illiterate(metadata);
      const [a, b] = [women, men].map((sex) => sex(metadata)?.[0]);
      if (!conditions || typeof a !== 'object' || typeof b !== 'object') return null;
      return { conditions, measure: null, compare: { variable: a.variable, a: a.valores![0], b: b.valores![0] } };
    },
  },
  {
    id: 'hablantes_entidad',
    name: 'Hablantes de lengua indígena: cada entidad frente al país',
    indicator: 'Hablantes de lengua indígena',
    definition: 'Población de 3 años y más que habla lengua indígena, en cada categoría del grupo frente al total que la contiene.',
    reading: null,
    mode: 'reference',
    criterion: null,
    minimumAge: null,
    parts: (metadata) => {
      const column = conceptColumn(metadata, 'habla_lengua_indigena');
      return column?.role === 'dichotomous' && column.positiveValue !== undefined
        ? { conditions: [column.name], measure: null, compare: null }
        : null;
    },
  },
];

/** The ones the edition of `metadata` has every variable of. */
export function availableGaps(metadata: VariableMetadata): GapPreset[] {
  const criteria = availableCriteria(metadata).map((c) => c.id);
  return PRESETS.flatMap(({ parts, ...preset }) => {
    const found = parts(metadata);
    if (!found) return [];
    const needed = [preset.criterion, found.compare?.criterion].filter((c) => c !== null && c !== undefined);
    if (needed.some((c) => !criteria.includes(c))) return [];
    const names = [...found.conditions.map((c) => (typeof c === 'string' ? c : c.variable)), found.measure ?? []].flat();
    const aged = names.every((name) => withMinimumAge(columnOf(metadata, name)!, preset.minimumAge, metadata));
    return aged ? [{ ...preset, ...found }] : [];
  });
}

/** Every variable of the file a gap with a name uses, those of its criteria included. */
export function gapPresetColumns({ conditions, measure, compare, criterion }: GapPreset, metadata: VariableMetadata): string[] {
  const sources = (id?: CriterionId | null) => availableCriteria(metadata).find((c) => c.id === id)?.sources ?? [];
  return [
    ...new Set([
      ...conditions.map((c) => (typeof c === 'string' ? c : c.variable)),
      ...[measure, compare?.variable].filter((v): v is string => !!v),
      ...sources(compare?.criterion),
      ...sources(criterion),
    ]),
  ];
}

/** `column` limited to the age of its indicator, unless it already is; `null` without the age. */
function withMinimumAge(
  column: VariableMetadataColumn,
  min: number | null,
  metadata: VariableMetadata,
): VariableMetadataColumn | null {
  if (min === null) return column;
  const { edad } = metadata.concepts;
  if (edad === undefined) return null;
  const has = [column.universeRule, column.indicatorRule].some((r) => r?.column === edad && r.min >= min);
  return has
    ? column
    : { ...column, indicatorRule: { column: edad, min }, universe: `población de ${min} años y más`,
        questionUniverse: column.questionUniverse ?? column.universe };
}

export interface GapSide {
  label: string;
  /** Its code in the variable that is compared; `null` in the total. */
  code: string | null;
}

export interface GapPlan {
  preset: GapPreset | null;
  mode: GapMode;
  condition: Condition | null;
  measure: VariableMetadataColumn | null;
  /** The variable the two groups come from, that of a criterion too; `null` against the total. */
  comparison: VariableMetadataColumn | null;
  /** As the request takes it; `null` against the total. */
  compare: GapComparison | null;
  a: GapSide | null;
  b: GapSide | null;
  criterion: Criterion | null;
  /** Every variable of the file it uses, those of its criteria included. */
  columns: VariableMetadataColumn[];
  universe: string;
  indicator: string;
  /** The criterion that a column of the file also says, to compare both. */
  checked: { criterion: Criterion; fileCriterion: VariableMetadataColumn } | null;
}

export function planGap(
  request: GapRequest,
  metadata: VariableMetadata,
  /** Finds the variables of the request, checked. */
  resolve: {
    condition(conditions: ConditionInput[]): { input: ConditionInput; column: VariableMetadataColumn };
    measure(name: string): VariableMetadataColumn;
    compare(name: string): VariableMetadataColumn;
  },
): GapPlan {
  const { conditions, measure, mode, compare, criterion } = request;
  if (request.preset && [conditions, measure, mode, compare].some((v) => v !== undefined)) {
    bad('template_preset_and_parts', 'Choose a gap with a name or write its parts, not both.');
  }
  const preset = request.preset ? availableGaps(metadata).find((p) => p.id === request.preset) : null;
  if (preset === undefined) {
    bad('template_preset_unavailable', `This edition cannot compute the gap "${request.preset}".`, { preset: request.preset });
  }
  if (preset && criterion && criterion !== preset.criterion) {
    bad('template_criterion_not_allowed', `"${preset.name}" has its own population and takes no other.`, { preset: preset.id });
  }
  const asked = preset ?? { conditions: conditions ?? [], measure: measure ?? null, mode: mode ?? 'pair', compare: compare ?? null, criterion: criterion ?? null };
  if (asked.conditions.length > 0 && asked.measure) {
    bad('template_condition_or_measure', 'A gap compares the share that meets a condition or the mean of a measure, not both.');
  }

  const byId = (id: CriterionId | null | undefined) => {
    if (!id) return null;
    return availableCriteria(metadata).find((c) => c.id === id)
      ?? bad('template_criterion_unavailable', `This edition cannot compute the criterion "${id}".`, { criterion: id });
  };
  const aged = (column: VariableMetadataColumn) => withMinimumAge(column, preset?.minimumAge ?? null, metadata)!;
  const measured = asked.measure ? aged(resolve.measure(asked.measure)) : null;
  const given = measured ? null : resolve.condition(asked.conditions);
  const condition = given && resolveCondition(given.input, aged(given.column));
  const population = byId(asked.criterion);

  // Two groups to choose, or none: against the total each category of the group is one.
  if (asked.mode === 'pair' ? !asked.compare : asked.compare) {
    bad('template_compare_categories', asked.mode === 'pair'
      ? 'Choose the two groups to compare.'
      : 'Against the total each category of the group is compared: leave out "compare".');
  }
  const groups = byId(asked.compare?.criterion);
  const comparison = groups?.column ?? (asked.compare ? resolve.compare(asked.compare.variable!) : null);
  const { a, b } = comparison ? sidesOf(comparison, asked.compare!) : { a: null, b: null };

  const uses = [
    [(condition?.column ?? measured)!],
    groups ? sourcesOf(groups, metadata) : comparison ? [comparison] : [],
    population ? sourcesOf(population, metadata) : [],
  ];
  const columns = uses.flat();
  const origin = (c: VariableMetadataColumn) => c.cutFrom ?? c.name;
  const repeated = columns.find((c, i) => columns.findIndex((o) => origin(o) === origin(c)) < i);
  if (repeated) {
    bad('template_variable_in_two_roles', `"${repeated.label}" is already used in this analysis.`, { variable: repeated.name });
  }
  const checked = [groups, population].flatMap((c) => {
    const file = c && fileCriterion(c, metadata);
    return file ? [{ criterion: c, fileCriterion: file }] : [];
  })[0];
  return {
    preset,
    mode: asked.mode,
    condition,
    measure: measured,
    comparison,
    compare: asked.compare && { ...asked.compare, a: a!.code!, b: b!.code! },
    a,
    b,
    criterion: population,
    columns,
    universe: universeOf(columns) ?? 'toda la población',
    indicator: preset?.indicator ?? condition?.label ?? `${measured!.label} promedio`,
    checked: checked ?? null,
  };
}

const sourcesOf = (criterion: Criterion, metadata: VariableMetadata) =>
  metadata.columns.filter((c) => criterion.sources.includes(c.name));

/** The two categories, valid and different; a criterion starts with who meets it. */
function sidesOf(column: VariableMetadataColumn, compare: GapComparison): { a: GapSide; b: GapSide } {
  const valid = answers(column);
  const codes = compare.criterion ? { a: compare.a ?? 'si', b: compare.b ?? 'no' } : compare;
  const side = (code: string | undefined) => valid.find((c) => c.code === code);
  const [a, b] = [side(codes.a), side(codes.b)];
  if (!a || !b || a.code === b.code) {
    bad('template_compare_categories', `Choose two different valid answers of "${column.label}".`, {
      variable: compare.variable ?? null, criterion: compare.criterion ?? null, a: codes.a ?? null, b: codes.b ?? null,
    });
  }
  return { a, b };
}

/** The population, the universe of what is measured and its answers, without looking at the groups. */
function baseSql({ condition, measure, criterion }: GapPlan, include: boolean): string {
  const population = criterion ? [conditionMetSql(resolveCondition(criterion.column.name, criterion.column))] : [];
  const figure = measure
    // A measure never counts its "not specified" codes.
    ? `${inUniverse(measure)}${notMissing(measure, false)}`
    : estimateBaseSql([condition!.column], include);
  return [...population, figure].map((s) => `COALESCE((${s}), false)`).join(' AND ');
}

/** Which of the two groups a record is in, in the universe of that variable; NULL in neither. */
function sideSql({ comparison, a, b }: GapPlan): string | null {
  if (!comparison) return null;
  const is = (side: GapSide) => `${inUniverse(comparison)} AND ${codeSql(comparison)} = ${lit(side.code!)}`;
  return `CASE WHEN ${is(a!)} THEN 'A' WHEN ${is(b!)} THEN 'B' END`;
}

/** Against the total, a "not specified" group is one more category or is left out of the total too. */
const groupBase = (group: VariableMetadataColumn | null, plan: GapPlan, include: boolean) =>
  plan.mode === 'reference' && group && !include && group.missingCodes?.length
    ? ` AND NOT COALESCE(${isMissingSql(group)}, false)`
    : '';

export function gapSql(
  plan: GapPlan,
  group: VariableMetadataColumn | null,
  include: boolean,
): Pick<GapQuery, 'y' | 'x' | 'side'> {
  const x = `${baseSql(plan, include)}${groupBase(group, plan, include)}`;
  const y = plan.measure
    ? `CASE WHEN ${x} THEN CAST(${quoteIdent(plan.measure.name)} AS DOUBLE) ELSE 0 END`
    : `(${x}) AND (${conditionMetSql(plan.condition!)})`;
  return { y, x, side: sideSql(plan) };
}

/**
 * One row: the records some "not specified" answer moves in or out of the figures, and those that
 * are in neither group because they did not specify the variable that is compared.
 */
export function gapMissingSql(plan: GapPlan, group: VariableMetadataColumn | null): string {
  const side = sideSql(plan);
  const base = (include: boolean) => `${baseSql(plan, include)}${groupBase(group, plan, include)}`;
  const moved = `(${base(true)}) AND NOT (${base(false)})${side ? ` AND (${side}) IS NOT NULL` : ''}`;
  const apart = plan.comparison ? `(${base(true)}) AND COALESCE(${isMissingSql(plan.comparison)}, false)` : 'false';
  return `SELECT COUNT(*) FILTER (WHERE ${moved}), COUNT(*) FILTER (WHERE ${apart}) FROM data`;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Leaves names in capitals as they are. */
const lowerFirst = (s: string) => (/^.[A-ZÁÉÍÓÚÑ0-9_]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
const count = (n: number) => new Intl.NumberFormat('es-MX').format(n);
const decimal = (n: number, digits = 1) =>
  n.toLocaleString('es-MX', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** «Cabe en el margen», as the contract says it. */
const WITHIN_MARGIN =
  'Cabe en el margen de error de la muestra: con estos datos no se puede afirmar que un grupo esté por encima del otro.';

/** The population the figures are about, e.g. «Población de 15 años y más, entre hablantes de lengua indígena». */
export function gapPopulation({ criterion, universe }: GapPlan): string {
  return upperFirst(`${universe}${criterion ? `, ${POPULATION[criterion.id]}` : ''}`);
}

/** The two figures of the whole file, to say them in words. */
export interface GapWhole {
  a: number | null;
  b: number | null;
  difference: number | null;
  withinMargin: boolean | null;
}

export function gapTexts(
  plan: GapPlan,
  include: boolean,
  [moved, apart]: [number, number],
  whole: GapWhole | null,
  words: { byGroup: string; inEach: string; group: string | null; crossed: string; total: string; method: string; sample: boolean },
) {
  const { preset, indicator, a, b, comparison, measure, condition } = plan;
  const reference = plan.mode === 'reference';
  const against = reference
    ? `cada ${lowerFirst(words.group ?? '')} frente a ${words.total}`
    : `${lowerFirst(a!.label)} frente a ${lowerFirst(b!.label)}`;
  const title = reference
    ? `${indicator}: ${against}${words.crossed}`
    : `${preset?.name ?? `${indicator}: ${against}`}${words.byGroup}`;
  // Against the total they can also be of the group.
  const where = condition && !reference ? ` en «${condition.column.label}»` : '';
  const missing = [
    moved === 0
      ? null
      : include
        ? 'Los «No especificado» de la condición cuentan en la base, pero no como casos que la cumplen.'
        : `Se ${moved === 1 ? 'excluye 1 registro' : `excluyen ${count(moved)} registros`} con «No especificado»${where}. Las cifras se calculan sólo con quienes respondieron.`,
    apart === 0
      ? null
      : `Quienes no especificaron «${comparison!.label}» (${count(apart)} ${apart === 1 ? 'registro' : 'registros'}) no están en ninguno de los dos grupos.`,
  ].filter((s) => s !== null);
  return {
    title,
    subtitle: gapPopulation(plan),
    question: reference
      ? `¿Qué tan distinta es cada ${lowerFirst(words.group ?? '')} de ${words.total} en «${indicator}»?`
      : `¿Qué tan distintos son «${a!.label}» y «${b!.label}» en «${indicator}»${words.inEach}?`,
    ...(whole && whole.difference !== null ? { reading: readingOf(plan, whole) } : {}),
    note: `Diferencia = ${reference ? 'cada categoría − el total' : `${lowerFirst(a!.label)} − ${lowerFirst(b!.label)}`}, en ${measure ? (measure.unit ?? 'unidades de la medida') : 'puntos porcentuales'}. ${words.method}${words.sample ? ' El margen de error de la diferencia toma en cuenta que los dos grupos vienen de la misma muestra.' : ''}`,
    missing: missing.length > 0 ? missing.join(' ') : null,
  };
}

function readingOf({ preset, a, b, measure }: GapPlan, whole: GapWhole): string {
  const scale = measure ? 1 : 100;
  // With one decimal, a difference under 1 can be hidden by the rounding of the two figures.
  const gap = Math.abs(whole.difference!) * scale;
  const digits = gap > 0 && gap < 1 ? 2 : 1;
  const say = (n: number | null) => decimal((n ?? 0) * scale, digits);
  const size = decimal(gap, digits);
  const unit = measure ? (measure.unit ? ` ${measure.unit}` : '') : '%';
  const text = preset?.reading
    ? preset.reading.replace('{a}', say(whole.a)).replace('{b}', say(whole.b)).replace('{diferencia}', size)
    : `${a!.label}: ${say(whole.a)}${unit}; ${lowerFirst(b!.label)}: ${say(whole.b)}${unit}. La diferencia es de ${size}${measure ? unit : ' puntos porcentuales'}.`;
  return whole.withinMargin ? `${text} ${WITHIN_MARGIN}` : text;
}

function bad(code: string, message: string, params?: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, ...(params ? { params } : {}) });
}
