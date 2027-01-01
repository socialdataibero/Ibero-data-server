import { BadRequestException } from '@nestjs/common';
import { inUniverse, isMissingSql, codeSql, lit } from './column-sql.js';
import { resolveCondition, type Condition, type ConditionInput } from './conditions.js';
import {
  availableCriteria,
  fileCriterion,
  universeOf,
  type Criterion,
  type CriterionId,
} from './criteria.js';
import { columnOf, type VariableMetadata, type VariableMetadataColumn } from './template-metadata.js';

/**
 * How many meet each combination of two to four yes/no conditions (contract `combinaciones@1`,
 * ticket 11 of `plantillas_pt2`). The combination is one computed variable, so its figures are
 * those of a distribution; `template-run.ts` runs it and adds the two rows that sum combinations.
 */

export interface CombinationRequest {
  preset?: string | null;
  /** Yes/no variables, by name or with `etiqueta`, the short way to say their "yes". */
  conditions?: ConditionInput[];
  /** Counts only the indigenous population of this definition: it is the 100%. */
  criterion?: CriterionId | null;
}

/** Codes of the computed variable that are not a combination (`10`, `01`…). */
export const NOT_SPECIFIED = 'ne';
export const ANY = 'al_menos_una';
export const ALL = 'todas';
/** The rows that sum combinations, never part of the 100%. */
export const DERIVED: string[] = [ANY, ALL];

/** `juegos` of the contract: they name concepts, so each edition uses its own columns. */
interface PresetDefinition {
  id: string;
  name: string;
  /** What the people are split by, for the title. */
  subject: string;
  definition: string;
  /** `{11}` is the percentage of that combination; `{personas}`, who the 100% is. */
  reading: string;
  conditions: [concept: keyof VariableMetadata['concepts'], label: string][];
  labels: Record<string, string>;
  criterion: CriterionId | null;
}

const PRESETS: PresetDefinition[] = [
  {
    id: 'lengua_autoadscripcion',
    name: 'Lengua indígena y autoadscripción indígena',
    subject: 'lengua indígena y autoadscripción indígena',
    definition:
      'Las cuatro combinaciones de la lengua y la autoadscripción indígena entre quienes respondieron las dos preguntas.',
    reading:
      'De cada 100 {personas}, {11} hablan lengua indígena y se consideran indígenas, {01} sólo se consideran y {10} sólo hablan.',
    conditions: [['habla_lengua_indigena', 'habla'], ['pertenencia_indigena', 'se considera']],
    labels: { '11': 'Habla y se considera', '10': 'Sólo habla', '01': 'Sólo se considera', '00': 'Ninguna' },
    criterion: null,
  },
  {
    id: 'indigena_afro',
    name: 'Lengua indígena, autoadscripción indígena y afrodescendiente',
    subject: 'lengua indígena, autoadscripción indígena y afrodescendiente',
    definition:
      'Las ocho combinaciones de la lengua, la autoadscripción indígena y la afrodescendiente entre quienes respondieron las tres preguntas.',
    reading: 'De cada 100 {personas}, {111} cumplen las tres condiciones.',
    conditions: [
      ['habla_lengua_indigena', 'habla lengua indígena'],
      ['pertenencia_indigena', 'se considera indígena'],
      ['afrodescendiente', 'se considera afrodescendiente'],
    ],
    labels: {
      '111': 'Habla, se considera indígena y se considera afrodescendiente',
      '110': 'Habla y se considera indígena',
      '101': 'Habla y se considera afrodescendiente',
      '011': 'Se considera indígena y afrodescendiente',
      '100': 'Sólo habla lengua indígena',
      '010': 'Sólo se considera indígena',
      '001': 'Sólo se considera afrodescendiente',
      '000': 'Ninguna',
    },
    criterion: null,
  },
  {
    id: 'hablantes_autoadscripcion_afro',
    name: 'Entre hablantes: autoadscripción indígena y afrodescendiente',
    subject: 'autoadscripción indígena y afrodescendiente',
    definition:
      'Las cuatro combinaciones de la autoadscripción indígena y la afrodescendiente entre quienes hablan lengua indígena y respondieron las dos preguntas.',
    reading:
      'De cada 100 hablantes de lengua indígena, {10} sólo se consideran indígenas, {11} se consideran indígenas y afrodescendientes y {00} ninguna de las dos.',
    conditions: [
      ['pertenencia_indigena', 'se considera indígena'],
      ['afrodescendiente', 'se considera afrodescendiente'],
    ],
    labels: {
      '11': 'Se considera indígena y afrodescendiente',
      '10': 'Sólo se considera indígena',
      '01': 'Sólo se considera afrodescendiente',
      '00': 'Ninguna',
    },
    criterion: 'lengua',
  },
];

/** A set of conditions with a name, over the columns of one edition. */
export interface CombinationPreset extends Omit<PresetDefinition, 'conditions'> {
  conditions: ConditionInput[];
}

/** The ones the edition of `metadata` has every variable of. */
export function availableCombinations(metadata: VariableMetadata): CombinationPreset[] {
  const criteria = availableCriteria(metadata).map((c) => c.id);
  return PRESETS.flatMap((preset) => {
    const conditions = preset.conditions.flatMap(([concept, etiqueta]) => {
      const name = metadata.concepts[concept];
      const column = name === undefined ? null : columnOf(metadata, name);
      return column?.role === 'dichotomous' && column.positiveValue !== undefined
        ? [{ variable: column.name, valores: [column.positiveValue], etiqueta }]
        : [];
    });
    if (conditions.length < preset.conditions.length) return [];
    if (preset.criterion !== null && !criteria.includes(preset.criterion)) return [];
    return [{ ...preset, conditions }];
  });
}

export interface CombinationPlan {
  preset: CombinationPreset | null;
  conditions: Condition[];
  criterion: Criterion | null;
  /** One category per combination, `ne`, and the two rows that sum them; empty for whoever does not count. */
  column: VariableMetadataColumn;
  /** Every variable of the file it uses, those of the criterion included. */
  columns: VariableMetadataColumn[];
  universe: string;
  subject: string;
  fileCriterion: VariableMetadataColumn | null;
}

const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Leaves names in capitals as they are. */
const lowerFirst = (s: string) => (/^.[A-ZÁÉÍÓÚÑ0-9_]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));
const joined = (parts: string[]) => parts.join(', ').replace(/, (?=[^,]*$)/, ' y ');
/** What a condition is called in the name of a combination. */
export const shortLabel = (c: Condition) =>
  lowerFirst(typeof c.input === 'object' && c.input.etiqueta?.trim() ? c.input.etiqueta.trim() : yesLabel(c.column));

/** How a yes/no variable is said when its "yes" is met; one called only "Sí" says nothing by itself. */
export function yesLabel(column: VariableMetadataColumn): string {
  const label = column.positiveLabel?.trim() ?? '';
  return label === '' || /^s[ií]\.?$/i.test(label) ? column.label : label;
}

export function planCombination(
  request: CombinationRequest,
  metadata: VariableMetadata,
  /** The yes/no variables of the conditions, checked. */
  resolve: (conditions: ConditionInput[]) => VariableMetadataColumn[],
): CombinationPlan {
  if (request.preset && request.conditions !== undefined) {
    bad('template_preset_and_parts', 'Choose a set of conditions with a name or write its conditions, not both.');
  }
  const preset = request.preset ? availableCombinations(metadata).find((p) => p.id === request.preset) : null;
  if (preset === undefined) {
    bad('template_preset_unavailable', `This edition cannot compute "${request.preset}".`, { preset: request.preset });
  }
  if (preset && request.criterion && request.criterion !== preset.criterion) {
    bad('template_criterion_not_allowed', `"${preset.name}" has its own population and takes no other.`, {
      preset: preset.id,
    });
  }
  const id = preset ? preset.criterion : (request.criterion ?? null);
  const criterion = id === null ? null : availableCriteria(metadata).find((c) => c.id === id);
  if (criterion === undefined) {
    bad('template_criterion_unavailable', `This edition cannot compute the criterion "${id}".`, { criterion: id });
  }

  const given = preset?.conditions ?? request.conditions ?? [];
  const columns = resolve(given);
  const conditions = given.map((input, i) => {
    const condition = resolveCondition(input, columns[i]);
    // The combinations are of each "yes" with each "no".
    if (condition.id !== columns[i].name) {
      bad('template_condition_not_yes', `A combination takes the "yes" of "${columns[i].label}", not other values.`, {
        variable: columns[i].name,
      });
    }
    return condition;
  });
  const repeated = columns.find((c, i) => columns.indexOf(c) < i || criterion?.sources.includes(c.name));
  if (repeated) {
    bad('template_variable_in_two_roles', `"${repeated.label}" is already used in this analysis.`, {
      variable: repeated.name,
    });
  }

  const all = [...columns, ...metadata.columns.filter((c) => criterion?.sources.includes(c.name))];
  const universe = universeOf(all) ?? 'toda la población';
  const labels = preset?.labels ?? {};
  return {
    preset,
    conditions,
    criterion,
    columns: all,
    universe,
    subject: preset?.subject ?? joined(conditions.map((c) => `«${shortLabel(c)}»`)),
    fileCriterion: criterion ? fileCriterion(criterion, metadata) : null,
    column: {
      name: 'combinacion',
      role: 'category',
      label: preset?.name ?? upperFirst(joined(conditions.map(shortLabel))),
      expression: combinationSql(conditions, criterion),
      categories: [
        ...codes(conditions.length).map((code) => ({ code, label: labels[code] ?? labelOf(code, conditions) })),
        { code: NOT_SPECIFIED, label: 'No especificado' },
        { code: ANY, label: 'Cumple al menos una' },
        { code: ALL, label: 'Cumple todas' },
      ],
      missingCodes: [NOT_SPECIFIED],
      universe,
    },
  };
}

/** `11`, `10`, `01`, `00`: the first condition is the first digit. */
function codes(size: number): string[] {
  return Array.from({ length: 2 ** size }, (_, i) => (2 ** size - 1 - i).toString(2).padStart(size, '0'));
}

function labelOf(code: string, conditions: Condition[]): string {
  const met = conditions.filter((_, i) => code[i] === '1').map(shortLabel);
  if (met.length === 0) return 'Ninguna';
  return met.length === 1 ? `Sólo ${met[0]}` : upperFirst(joined(met));
}

/** Empty without all the questions asked (or outside the population), then `ne`, then a digit per condition. */
function combinationSql(conditions: Condition[], criterion: Criterion | null): string {
  const columns = conditions.map((c) => c.column);
  const counted = [
    ...columns.map((c) => `(${inUniverse(c)})`),
    ...(criterion ? [`COALESCE(${codeSql(criterion.column)} = ${lit('si')}, false)`] : []),
  ].join(' AND ');
  const missing = columns.map((c) => `(${isMissingSql(c)})`).join(' OR ');
  const digits = conditions.map((c) => `CASE WHEN ${c.test} THEN '1' ELSE '0' END`).join(' || ');
  return `(CASE WHEN NOT (${counted}) THEN NULL WHEN ${missing} THEN '${NOT_SPECIFIED}' ELSE ${digits} END)`;
}

/**
 * The category of each row for the two readings of a distribution: every combination, and whether
 * any condition is met. NULL for the rows that do not count; `ne` counts with `include`.
 */
export function combinationCategories({ column, conditions }: CombinationPlan, include: boolean) {
  const code = include ? column.expression! : `NULLIF(${column.expression!}, '${NOT_SPECIFIED}')`;
  const none = '0'.repeat(conditions.length);
  return {
    each: code,
    any: `CASE ${code} WHEN '${NOT_SPECIFIED}' THEN 'otras' WHEN '${none}' THEN 'otras' ELSE
      CASE WHEN ${code} IS NOT NULL THEN '${ANY}' END END`,
    missing: `COALESCE(${column.expression!} = '${NOT_SPECIFIED}', false)`,
  };
}

/** How a figure says that it is only about the people who meet a criterion. */
export const POPULATION: Record<CriterionId, string> = {
  lengua: 'entre hablantes de lengua indígena',
  autoadscripcion: 'entre quienes se consideran indígenas',
  habla_y_se_considera: 'entre quienes hablan lengua indígena y se consideran indígenas',
};

const count = (n: number) => new Intl.NumberFormat('es-MX').format(n);
const percent = (share: number) =>
  (share * 100).toLocaleString('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function combinationTexts(
  plan: CombinationPlan,
  include: boolean,
  missing: number,
  /** The share of a combination in the whole file. */
  share: (code: string) => number | null,
  words: { people: string; byGroup: string; inEach: string; method: string },
) {
  const { people } = words;
  const population = plan.criterion ? `, ${POPULATION[plan.criterion.id]}` : '';
  const universe = `${plan.universe}${population}`;
  const who = /^población (?=de )/.test(plan.universe) ? plan.universe.replace(/^población/, people) : people;
  const shares = [...(plan.preset?.reading ?? '').matchAll(/\{([01]+)\}/g)].map(([, code]) => share(code));
  const reading =
    plan.preset && shares.every((s) => s !== null)
      ? plan.preset.reading.replace('{personas}', who).replace(/\{([01]+)\}/g, (_, code: string) => percent(share(code)!))
      : undefined;
  return {
    title: `${upperFirst(people)} según ${plan.subject}${population}${words.byGroup}`,
    subtitle: combinationPopulation(plan),
    question: `¿Cuántas ${people} cumplen cada combinación de condiciones a la vez${words.inEach}?`,
    ...(reading ? { reading } : {}),
    note: `${words.method} Porcentaje respecto a ${universe.startsWith('toda') ? '' : 'la '}${universe}. Las combinaciones suman 100%; «cumple al menos una» y «cumple todas» son sumas de ellas.`,
    missing:
      missing === 0
        ? null
        : include
          ? `Se muestra «No especificado» como una categoría más: quien no especificó alguna condición. Los porcentajes se calculan sobre todo el universo: ${universe}.`
          : `${missing === 1 ? 'Se excluye 1 registro que no especificó' : `Se excluyen ${count(missing)} registros que no especificaron`} alguna condición. Los porcentajes se calculan sólo sobre quienes respondieron todas.`,
  };
}

/** The population the 100% is, e.g. «Población de 3 años y más, entre hablantes de lengua indígena». */
export function combinationPopulation({ criterion, universe }: CombinationPlan): string {
  return upperFirst(`${universe}${criterion ? `, ${POPULATION[criterion.id]}` : ''}`);
}

export function combinationWarnings({ columns, universe }: CombinationPlan): { code: string; message: string }[] {
  if (new Set(columns.map((c) => c.universe ?? 'toda la población')).size < 2) return [];
  return [
    {
      code: 'common_universe',
      message: `Las condiciones no se preguntan a la misma población: el universo es el que comparten (${universe}). Quien no recibió alguna de las preguntas no cuenta.`,
    },
  ];
}

function bad(code: string, message: string, params?: Record<string, unknown>): never {
  throw new BadRequestException({ code, message, ...(params ? { params } : {}) });
}
