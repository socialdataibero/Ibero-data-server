import type { ConditionInput, ConditionRange } from './conditions.js';
import type { CriterionId } from './criteria.js';
import { columnOf, type VariableMetadata, type VariableMetadataColumn } from './template-metadata.js';

/**
 * The ratios with a name (`predefinidas` of the contract `razon@1`). They name concepts, not
 * columns, so each edition uses its own; names, readings and definitions are the contract's, in
 * Spanish because they are shown as they are.
 */
export interface RatioPreset {
  id: string;
  name: string;
  /** What a figure says; `{razon}` is the figure, and `{multiplicador}` and `{edadInicial}` are filled. */
  reading: string;
  definition: string;
  numerator: ConditionInput[];
  denominator: ConditionInput[];
  /** The criterion it starts with; `null`: it takes none, because it already is about that population. */
  criterion: CriterionId | null;
  /** A figure to compare with, before the multiplier: men and women at 1. */
  parity: boolean;
  /** Its numerator is part of its denominator, so it never goes over the multiplier. */
  bounded: boolean;
}

/** From what age the population of the ratio counts; the youngest group is named after it. */
export const START_AGE = '{edadInicial}';

type Conditions = (metadata: VariableMetadata) => ConditionInput[] | null;
interface Definition extends Omit<RatioPreset, 'numerator' | 'denominator' | 'parity' | 'bounded'> {
  numerator: Conditions;
  denominator: Conditions;
  parity?: true;
  bounded?: true;
}

export const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

export function conceptColumn(metadata: VariableMetadata, concept: keyof VariableMetadata['concepts']) {
  const name = metadata.concepts[concept];
  return name === undefined ? null : columnOf(metadata, name);
}

/** The valid answers of a variable of codes. */
export const answers = (column: VariableMetadataColumn) =>
  (column.categories ?? []).filter((c) => c.code !== '' && !column.missingCodes?.includes(c.code));

/**
 * One sex by the label of its category, because each file has its own codes (1 and 3 in the 2020
 * census). It must be a single one.
 */
const sex = (labels: string[], etiqueta: string): Conditions => (metadata) => {
  const column = conceptColumn(metadata, 'sexo');
  if (!column || !['category', 'dichotomous'].includes(column.role)) return null;
  const found = answers(column).filter((c) => labels.includes(plain(c.label)));
  return found.length === 1 ? [{ variable: column.name, valores: [found[0].code], etiqueta }] : null;
};
export const men = sex(['hombre', 'hombres', 'masculino'], 'hombres');
export const women = sex(['mujer', 'mujeres', 'femenino'], 'mujeres');

const age = (rangos: ConditionRange[], etiqueta: string): Conditions => (metadata) => {
  const column = conceptColumn(metadata, 'edad');
  return column?.role === 'measure' ? [{ variable: column.name, rangos, etiqueta }] : null;
};
const working = age([[15, 64]], 'personas de 15 a 64 años');
const children = age([[0, 14]], `personas de ${START_AGE} a 14 años`);

/** The "yes" of a yes/no variable or, with `no`, its other answers. */
const answer = (
  concept: keyof VariableMetadata['concepts'],
  etiqueta: string,
  no = false,
): Conditions => (metadata) => {
  const column = conceptColumn(metadata, concept);
  if (column?.role !== 'dichotomous' || column.positiveValue === undefined) return null;
  const valores = no
    ? answers(column).flatMap((c) => (c.code === column.positiveValue ? [] : [c.code]))
    : [column.positiveValue];
  return valores.length > 0 ? [{ variable: column.name, valores, etiqueta }] : null;
};
const speakers = answer('habla_lengua_indigena', 'hablantes de lengua indígena');

const all = (...parts: Conditions[]): Conditions => (metadata) => {
  const conditions = parts.map((part) => part(metadata));
  return conditions.every((c) => c !== null) ? conditions.flat() : null;
};

const PRESETS: Definition[] = [
  {
    id: 'relacion_hombres_mujeres',
    name: 'Relación hombres-mujeres',
    reading: '{razon} hombres por cada {multiplicador} mujeres',
    definition: 'Cociente del número de hombres entre el de mujeres, por cien.',
    numerator: men,
    denominator: women,
    criterion: 'lengua',
    parity: true,
  },
  {
    id: 'razon_dependencia_total',
    name: 'Razón de dependencia',
    reading: '{razon} personas en edad de dependencia por cada {multiplicador} en edad productiva',
    definition:
      'Cociente de la suma de la población menor de 15 años y la mayor de 64, entre la población de 15 a 64 años, por cien.',
    numerator: age([[0, 14], [65, null]], `personas de ${START_AGE} a 14 años y de 65 años y más`),
    denominator: working,
    criterion: 'lengua',
  },
  {
    id: 'razon_dependencia_infantil',
    name: 'Razón de dependencia infantil',
    reading: `{razon} personas de ${START_AGE} a 14 años por cada {multiplicador} de 15 a 64`,
    definition: 'Población de 0 a 14 años entre la población de 15 a 64 años, por cien.',
    numerator: children,
    denominator: working,
    criterion: 'lengua',
  },
  {
    id: 'razon_dependencia_vejez',
    name: 'Razón de dependencia de vejez',
    reading: '{razon} personas de 65 años y más por cada {multiplicador} de 15 a 64',
    definition: 'Población de 65 años y más entre la población de 15 a 64 años, por cien.',
    numerator: age([[65, null]], 'personas de 65 años y más'),
    denominator: working,
    criterion: 'lengua',
  },
  {
    // From 60, as INEGI publishes it, although old-age dependency starts at 65.
    id: 'indice_envejecimiento',
    name: 'Índice de envejecimiento',
    reading: `{razon} personas de 60 años y más por cada {multiplicador} de ${START_AGE} a 14 años`,
    definition: 'Personas de 60 años y más por cada 100 menores de 15 años.',
    numerator: age([[60, null]], 'personas de 60 años y más'),
    denominator: children,
    criterion: 'lengua',
  },
  {
    id: 'monolinguismo',
    name: 'Monolingüismo',
    reading: '{razon} de cada {multiplicador} hablantes de lengua indígena no hablan español',
    definition:
      'Población de 3 años y más que habla lengua indígena y no habla español, respecto al total de hablantes de lengua indígena de la misma edad, por cien.',
    numerator: all(speakers, answer('habla_espanol', 'que no hablan español', true)),
    denominator: speakers,
    criterion: null,
    bounded: true,
  },
  {
    id: 'hablantes_por_cada_100_que_se_consideran',
    name: 'Hablantes por cada 100 personas que se consideran indígenas',
    reading: '{razon} hablantes de lengua indígena por cada {multiplicador} personas que se consideran indígenas',
    definition:
      'Población de 3 años y más que habla lengua indígena por cada 100 personas de 3 años y más que se consideran indígenas.',
    numerator: speakers,
    denominator: answer('pertenencia_indigena', 'personas que se consideran indígenas'),
    criterion: null,
  },
];

/** The ones the edition of `metadata` has every variable of. */
export function availablePresets(metadata: VariableMetadata): RatioPreset[] {
  return PRESETS.flatMap((preset) => {
    const numerator = preset.numerator(metadata);
    const denominator = preset.denominator(metadata);
    if (!numerator || !denominator) return [];
    return [{ ...preset, numerator, denominator, parity: preset.parity ?? false, bounded: preset.bounded ?? false }];
  });
}
