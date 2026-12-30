import { BadRequestException } from '@nestjs/common';
import type { RatioQuery } from '../analysis/standard-error.js';
import { codeSql, lit, rulesOf } from './column-sql.js';
import { conditionMetSql, emptyIsMissing, estimateBaseSql, resolveCondition, type Condition, type ConditionInput } from './conditions.js';
import { availableCriteria, universeOf, type Criterion, type CriterionId } from './criteria.js';
import { availablePresets, START_AGE, type RatioPreset } from './ratio-presets.js';
import type { VariableMetadata, VariableMetadataColumn } from './template-metadata.js';

/**
 * The ratio of two populations, neither of which has to be inside the other (contract `razon@1`,
 * ticket 9 of `plantillas_pt2`): what is asked, its SQL and its texts. `template-run.ts` runs it.
 */

export const MULTIPLIERS = [100, 1000] as const;
export type Multiplier = (typeof MULTIPLIERS)[number];

/** A ratio with a name (`preset`) or one of the user's (`numerator` and `denominator`). */
export interface RatioRequest {
  preset?: string | null;
  numerator?: ConditionInput[];
  denominator?: ConditionInput[];
  /** What the user calls their ratio. */
  ratioName?: string;
  /** Counts only the indigenous population of this definition, in both parts. */
  criterion?: CriterionId | null;
  multiplier?: Multiplier;
}

interface Side {
  /** Joined with AND. */
  conditions: Condition[];
  /** Ready for a sentence: as it was named or, written from the choice, in quotes. */
  text: string;
}

export interface RatioPlan {
  preset: RatioPreset | null;
  name: string;
  numerator: Side;
  denominator: Side;
  criterion: Criterion | null;
  multiplier: Multiplier;
  reading: string;
  /** Every variable of the file it uses, those of the criterion included. */
  columns: VariableMetadataColumn[];
  /** Who was asked all of them. */
  universe: string;
  /** The youngest age that counts, when it changes the group of children of the preset. */
  startAge: number | null;
  /** A column of the file that says the same as the criterion, to compare both. */
  fileCriterion: VariableMetadataColumn | null;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const columnsOf = (conditions: Condition[]) => [...new Set(conditions.map((c) => c.column))];

export function planRatio(
  request: RatioRequest,
  metadata: VariableMetadata,
  /** The variable of a condition of `input`, checked. */
  resolve: (input: 'numerator' | 'denominator', conditions: ConditionInput[]) => VariableMetadataColumn[],
): RatioPlan {
  const multiplier = request.multiplier ?? 100;
  const own = request.numerator !== undefined || request.denominator !== undefined;
  if (request.preset && (own || request.ratioName !== undefined)) {
    bad('template_ratio_preset_and_parts', 'Choose a ratio with a name or write its two parts, not both.');
  }
  const preset = request.preset ? availablePresets(metadata).find((p) => p.id === request.preset) : null;
  if (preset === undefined) {
    bad('template_ratio_preset_unavailable', `This edition cannot compute the ratio "${request.preset}".`, {
      preset: request.preset,
    });
  }
  const criterion = request.criterion
    ? availableCriteria(metadata).find((c) => c.id === request.criterion)
    : null;
  if (criterion === undefined) {
    bad('template_criterion_unavailable', `This edition cannot compute the criterion "${request.criterion}".`, {
      criterion: request.criterion,
    });
  }
  if (criterion && preset?.criterion === null) {
    bad('template_criterion_not_allowed', `"${preset.name}" already is about one population and takes no criterion.`, {
      preset: preset.id,
    });
  }

  const start = criterion ? minimumAge(criterion, metadata) : 0;
  const fill = (text: string) =>
    text.replaceAll('{multiplicador}', String(multiplier)).replaceAll(START_AGE, String(start));
  const side = (input: 'numerator' | 'denominator'): Side => {
    const given = (preset ?? request)[input] ?? [];
    const columns = resolve(input, given);
    const conditions = [
      ...new Map(
        given.map((c, i) => {
          const named = typeof c !== 'string' && c.etiqueta ? { ...c, etiqueta: fill(c.etiqueta) } : c;
          const condition = resolveCondition(named, columns[i]);
          return [condition.id, condition] as const;
        }),
      ).values(),
    ];
    const named = conditions.every((c) => typeof c.input !== 'string' && c.input.etiqueta);
    const label = conditions.map((c) => c.label).join(preset ? ' ' : ' y ');
    return { conditions, text: named ? label : `«${label}»` };
  };
  const [numerator, denominator] = [side('numerator'), side('denominator')];
  const columns = [
    ...new Set([
      ...columnsOf([...numerator.conditions, ...denominator.conditions]),
      ...metadata.columns.filter((c) => criterion?.sources.includes(c.name)),
    ]),
  ];
  const parts = `${numerator.text} por cada ${multiplier} ${denominator.text}`;
  return {
    preset,
    name: preset?.name ?? (request.ratioName?.trim() || upperFirst(parts)),
    numerator,
    denominator,
    criterion,
    multiplier,
    reading: preset ? fill(preset.reading) : `{razon} ${parts}`,
    columns,
    universe: universeOf(columns) ?? 'toda la población',
    startAge: start > 0 && preset?.reading.concat(...labels(preset)).includes(START_AGE) ? start : null,
    fileCriterion: criterion ? fileCriterion(criterion, metadata) : null,
  };
}

const labels = (preset: RatioPreset) =>
  [...preset.numerator, ...preset.denominator].map((c) => (typeof c === 'string' ? c : (c.etiqueta ?? '')));

/** The age every question of the criterion is asked from; 0 when none has a rule over the age. */
function minimumAge(criterion: Criterion, metadata: VariableMetadata): number {
  const rules = metadata.columns.filter((c) => criterion.sources.includes(c.name)).flatMap(rulesOf);
  return Math.max(0, ...rules.filter((r) => r.column === metadata.concepts.edad).map((r) => r.min));
}

/** The files prepared for some analyses bring `habla_y_se_considera` already computed. */
function fileCriterion(criterion: Criterion, metadata: VariableMetadata): VariableMetadataColumn | null {
  if (criterion.id !== 'habla_y_se_considera') return null;
  return (
    metadata.columns.find(
      (c) => c.name.toLowerCase() === criterion.id && c.role === 'dichotomous' && c.positiveValue !== undefined,
    ) ?? null
  );
}

/**
 * Both parts use the same variables: a "not specified" answer meets neither, so leaving it out or
 * in gives the same figure. The criterion does not matter, because it holds for both parts.
 */
export function missingHasNoEffect(plan: RatioPlan): boolean {
  const [above, below] = [plan.numerator, plan.denominator].map((s) => columnsOf(s.conditions));
  return above.length === below.length && above.every((c) => below.includes(c));
}

/** Both parts over the universe of every variable; the criterion is one more, with its three states. */
export function ratioSql(plan: RatioPlan, include: boolean): Pick<RatioQuery, 'y' | 'x' | 'cases'> {
  const { numerator, denominator, criterion } = plan;
  const columns = columnsOf([...numerator.conditions, ...denominator.conditions]);
  const base = estimateBaseSql(criterion ? [criterion.column, ...columns] : columns, include);
  const population = criterion ? [conditionMetSql(resolveCondition(criterion.column.name, criterion.column))] : [];
  const part = ({ conditions }: Side) => [base, ...population, ...conditions.map(conditionMetSql)].join(' AND ');
  const x = part(denominator);
  return { y: part(numerator), x, cases: x };
}

/** The records some "not specified" answer leaves out of a part they would count in. */
export function ratioMissingSql(plan: RatioPlan): string {
  if (missingHasNoEffect(plan)) return 'SELECT 0';
  const [out, all] = [ratioSql(plan, false), ratioSql(plan, true)];
  const lost = (part: 'y' | 'x') => `((${all[part]}) AND NOT COALESCE(${out[part]}, false))`;
  return `SELECT COUNT(*) FILTER (WHERE ${lost('y')} OR ${lost('x')}) FROM data`;
}

/** The records where the file and the criterion disagree on who meets it, or `null` without that column. */
export function fileCriterionSql({ criterion, fileCriterion: file }: RatioPlan): string | null {
  if (!criterion || !file) return null;
  const state = criterion.column.expression!;
  return `SELECT COUNT(*) FILTER (WHERE ${state} IS NOT NULL
    AND (${state} = 'si') <> COALESCE(${codeSql(file)} = ${lit(file.positiveValue!)}, false)) FROM data`;
}

const count = (n: number) => new Intl.NumberFormat('es-MX').format(n);

/** The population the figures are about, e.g. «Habla lengua indígena, población de 3 años y más». */
export function ratioPopulation({ criterion, universe }: RatioPlan): string {
  return criterion ? `${criterion.label}, ${universe}` : upperFirst(universe);
}

export function ratioTexts(
  plan: RatioPlan,
  include: boolean,
  missing: number,
  words: { byGroup: string; inEach: string; method: string },
) {
  const { preset, numerator, denominator, multiplier } = plan;
  // A variable of both parts changes nothing: its "not specified" meets neither.
  const [above, below] = [numerator, denominator].map((s) => columnsOf(s.conditions));
  const unspecified = [...above.filter((c) => !below.includes(c)), ...below.filter((c) => !above.includes(c))]
    .filter((c) => c.missingCodes?.length || emptyIsMissing(c))
    .map((c) => `«${c.label}»`)
    .join(' y ');
  const many = /^(personas|mujeres)\b/.test(numerator.text) ? 'Cuántas' : 'Cuántos';
  return {
    title: `${plan.name}${words.byGroup}`,
    subtitle: ratioPopulation(plan),
    question: preset
      ? `¿${many} ${numerator.text} hay por cada ${multiplier} ${denominator.text}${words.inEach}?`
      : `¿Cuál es la razón entre ${numerator.text} y ${denominator.text}${words.inEach}?`,
    reading: plan.reading,
    note: `Razón = ${multiplier} × ${numerator.text} ÷ ${denominator.text}. ${upperFirst(plan.universe)}. ${words.method}`,
    missing:
      missing === 0
        ? null
        : include
          ? `${missing === 1 ? 'El registro' : `Los ${count(missing)} registros`} con «No especificado» en ${unspecified} ${missing === 1 ? 'cuenta' : 'cuentan'} en la parte de la razón que no usa esa variable.`
          : `${missing === 1 ? 'Se excluye 1 registro' : `Se excluyen ${count(missing)} registros`} con «No especificado» en ${unspecified}: no ${missing === 1 ? 'cuenta' : 'cuentan'} en ninguna de las dos partes de la razón.`,
  };
}

/** The warnings that come from what was chosen, before looking at the figures. */
export function ratioWarnings(plan: RatioPlan, disagreements: number): { code: string; message: string }[] {
  const out: { code: string; message: string }[] = [];
  const { criterion, startAge, universe, columns } = plan;
  if (new Set(columns.map((c) => c.universe ?? 'toda la población')).size > 1) {
    out.push({
      code: 'common_universe',
      message: `La razón se calcula sobre la población a la que se le hicieron todas las preguntas que usa (${universe}); quien quedó fuera de alguna no cuenta en ninguna de las dos partes.`,
    });
  }
  if (criterion && startAge !== null) {
    out.push({
      code: 'children_start_age',
      message: `Con el criterio «${criterion.label}», sus preguntas se aplican desde los ${startAge} años: el grupo infantil es de ${startAge} a 14 años y así se etiqueta. La cifra no es comparable con la de toda la población de 0 a 14 años: la razón de dependencia sale más baja y el índice de envejecimiento más alto.`,
    });
  }
  if (missingHasNoEffect(plan)) {
    out.push({
      code: 'missing_no_effect',
      message:
        'El botón de no especificados no cambia esta razón: el numerador y el denominador usan las mismas variables, y un «No especificado» no cumple ninguna de las dos condiciones.',
    });
  }
  if (disagreements > 0) {
    out.push({
      code: 'criterion_differs_from_file',
      message: `La columna «${plan.fileCriterion!.name}» del archivo no coincide con el criterio «${criterion!.label}» en ${count(disagreements)} ${disagreements === 1 ? 'registro' : 'registros'}. La razón usa el criterio que calcula la plataforma.`,
    });
  }
  return out;
}

function bad(code: string, message: string, params?: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, ...(params ? { params } : {}) });
}
