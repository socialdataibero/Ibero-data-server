import type { Concept } from '../harmonizer/variables/variable-role.js';
import { codeSql, inUniverse, lit, notMissing } from './column-sql.js';
import { columnOf, type VariableMetadata, type VariableMetadataColumn } from './template-metadata.js';

/**
 * The definitions of indigenous population an analysis can choose (`criterios_indigenas` of the
 * contracts, `plantillas_pt2`, ticket 7). They overlap on purpose: each is a population of its
 * own, so one is chosen and they are never added up or shown as categories.
 */
interface CriterionDefinition {
  id: string;
  label: string;
  /** How to say that a record does not meet it. */
  no: string;
  /** What is asked; a record meets the criterion with a "yes" in all of them. */
  concepts: Concept[];
}

const CRITERIA = [
  {
    id: 'lengua',
    label: 'Habla lengua indígena',
    no: 'No habla lengua indígena',
    concepts: ['habla_lengua_indigena'],
  },
  {
    id: 'autoadscripcion',
    label: 'Se considera indígena',
    no: 'No se considera indígena',
    concepts: ['pertenencia_indigena'],
  },
  {
    id: 'habla_y_se_considera',
    label: 'Habla lengua indígena y se considera indígena',
    no: 'No habla lengua indígena o no se considera indígena',
    concepts: ['habla_lengua_indigena', 'pertenencia_indigena'],
  },
] as const satisfies CriterionDefinition[];

export type CriterionId = (typeof CRITERIA)[number]['id'];
export const CRITERION_IDS = CRITERIA.map((c) => c.id);

export interface Criterion {
  id: CriterionId;
  label: string;
  /** The columns of the file it is computed from. */
  sources: string[];
  /**
   * One yes/no variable, `si`, `no` or `no_especificado`, empty outside its universe. Estimates
   * take it as one more variable, never its sources: someone who does not speak the language
   * and did not answer the other question is a "no", not a "not specified".
   */
  column: VariableMetadataColumn;
}

/**
 * The criteria the edition of `metadata` can compute: those whose concepts are all in a yes/no
 * column with its "yes" code.
 */
export function availableCriteria(metadata: VariableMetadata): Criterion[] {
  return CRITERIA.flatMap(({ id, label, no, concepts }) => {
    const sources = concepts.flatMap((concept) => {
      const name = metadata.concepts[concept];
      const column = name === undefined ? null : columnOf(metadata, name);
      return column?.role === 'dichotomous' && column.positiveValue !== undefined ? [column] : [];
    });
    if (sources.length < concepts.length) return [];
    const universe = universeOf(sources);
    const column: VariableMetadataColumn = {
      name: `criterio_${id}`,
      role: 'dichotomous',
      label,
      expression: criterionSql(sources),
      categories: [
        { code: 'si', label },
        { code: 'no', label: no },
        { code: 'no_especificado', label: 'No especificado' },
      ],
      missingCodes: ['no_especificado'],
      positiveValue: 'si',
      positiveLabel: label,
      ...(universe ? { universe } : {}),
    };
    return [{ id, label, sources: sources.map((c) => c.name), column }];
  });
}

/** One "no" is enough for `no`, whatever the other answer; `si` needs every "yes". */
function criterionSql(sources: VariableMetadataColumn[]): string {
  const each = (test: (c: VariableMetadataColumn) => string, by: 'AND' | 'OR') =>
    sources.map((c) => `(${test(c)})`).join(` ${by} `);
  const yes = (c: VariableMetadataColumn) => `${codeSql(c)} = ${lit(c.positiveValue!)}`;
  return [
    `(CASE WHEN NOT (${each(inUniverse, 'AND')}) THEN NULL`,
    `WHEN ${each((c) => `NOT (${yes(c)})${notMissing(c, false)}`, 'OR')} THEN 'no'`,
    `WHEN ${each(yes, 'AND')} THEN 'si'`,
    `ELSE 'no_especificado' END)`,
  ].join(' ');
}

/** Who was asked all of `sources`: the narrowest universe or, when they cannot be compared, each one. */
export function universeOf(sources: VariableMetadataColumn[]): string | undefined {
  const limited = sources.filter((c) => c.universe !== undefined && !/^toda/i.test(c.universe));
  const minimum = (c: VariableMetadataColumn) =>
    Math.max(...[c.universeRule, c.indicatorRule].map((rule) => rule?.min ?? -Infinity));
  const ruled = new Set(limited.flatMap((c) => [c.universeRule?.column, c.indicatorRule?.column]).filter(Boolean));
  const comparable = ruled.size === 1 && limited.every((c) => minimum(c) > -Infinity);
  const kept = comparable ? [limited.reduce((a, b) => (minimum(b) > minimum(a) ? b : a))] : limited;
  const texts = [...new Set((kept.length > 0 ? kept : sources).flatMap((c) => c.universe ?? []))];
  return texts.join(' y ') || undefined;
}

/** The files prepared for some analyses bring `habla_y_se_considera` already computed. */
export function fileCriterion(criterion: Criterion, metadata: VariableMetadata): VariableMetadataColumn | null {
  if (criterion.id !== 'habla_y_se_considera') return null;
  return (
    metadata.columns.find(
      (c) => c.name.toLowerCase() === criterion.id && c.role === 'dichotomous' && c.positiveValue !== undefined,
    ) ?? null
  );
}

/** How many records the file and the criterion disagree on. */
export function fileCriterionSql(criterion: Criterion, file: VariableMetadataColumn): string {
  const state = criterion.column.expression!;
  return `SELECT COUNT(*) FILTER (WHERE ${state} IS NOT NULL
    AND (${state} = 'si') <> COALESCE(${codeSql(file)} = ${lit(file.positiveValue!)}, false)) FROM data`;
}
