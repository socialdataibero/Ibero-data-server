import { MAX_BREAKDOWNS, origin } from './breakdowns.js';
import { emptyIsMissing, type ConditionInput } from './conditions.js';
import { availableCriteria, type CriterionId } from './criteria.js';
import { availableCombinations, yesLabel } from './condition-combinations.js';
import { availableGaps, gapPresetColumns, type GapPreset } from './gap.js';
import { answers, availablePresets, START_AGE } from './ratio-presets.js';
import type { VariableMetadata, VariableMetadataColumn, VariableRole } from './template-metadata.js';

/**
 * The three base templates of the proposal (section 7) plus the ratio, the combinations and the gap, written in code for the demo. In the full
 * plan they become JSON contracts checked against their schema and read by a generic orchestrator
 * (`planes-pendientes/plantillas-analisis.md`, phase 5). Names, descriptions and texts are copied
 * from the contracts of the second round (`plantillas_pt2`, ticket 8), in Spanish because they are shown as they are.
 */

export const TEMPLATE_IDS = ['distribution', 'proportion', 'weighted_mean', 'ratio', 'combinations', 'gap'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export type InputName = 'variable' | 'conditions' | 'numerator' | 'denominator' | 'measure' | 'compare' | 'group' | 'breakdowns';
export type MissingChoice = 'exclude' | 'include';
/** What to do with a figure of low precision: show it with a mark, or leave its cell empty. */
export type LowPrecisionChoice = 'mark' | 'omit';

export interface InputSpec {
  name: InputName;
  /** Label of its selector. */
  label: string;
  help: string;
  roles: VariableRole[];
  optional: boolean;
  /** Present when the input takes a list. */
  multiple?: { min: number; max: number };
  /** Most categories a variable may have here (from its metadata). */
  maxCategories?: number;
}

export interface TemplateDefinition {
  id: TemplateId;
  version: number;
  /** `<id>@<version>` of the contract it comes from. */
  contract: string;
  name: string;
  description: string;
  /** What the chart is for: compare or part of the whole (section 6.8). */
  purpose: 'compare' | 'part_of_whole';
  inputs: InputSpec[];
  /**
   * Input whose "not specified" codes the user may include or exclude (in a ratio, those of every
   * variable it uses); `null`: always excluded.
   */
  missingInput: 'variable' | 'conditions' | 'numerator' | null;
}

const GROUP_ROLES: VariableRole[] = ['geographic', 'category', 'ordinal', 'dichotomous'];

/** The inputs that take conditions. */
const CONDITION_INPUTS: InputName[] = ['conditions', 'numerator', 'denominator'];

/** What a condition written with its values or ranges takes; its name alone, only a yes/no variable. */
export const CONDITION_ROLES: VariableRole[] = ['dichotomous', 'category', 'ordinal', 'measure'];

const group = (help: string): InputSpec => ({
  name: 'group',
  label: 'Por grupo (opcional)',
  help,
  roles: GROUP_ROLES,
  optional: true,
  maxCategories: 50,
});

/** Splits every figure further; the result has each combination and its «Todos». */
const breakdowns: InputSpec = {
  name: 'breakdowns',
  label: 'Cruzar por (opcional)',
  help: 'Parte cada cifra por otras variables, por ejemplo sexo y grupos de edad.',
  roles: ['category', 'ordinal', 'dichotomous'],
  optional: true,
  multiple: { min: 0, max: MAX_BREAKDOWNS },
  maxCategories: 30,
};

/** One part of a ratio: conditions met all at once. */
const side = (name: 'numerator' | 'denominator', label: string, help: string): InputSpec => ({
  name,
  label,
  help,
  roles: ['dichotomous'],
  optional: false,
  multiple: { min: 1, max: 3 },
});

export const TEMPLATES: TemplateDefinition[] = [
  {
    id: 'proportion',
    version: 3,
    contract: 'proporcion@3',
    name: 'Proporción',
    description:
      'Para una o varias condiciones, cuántas unidades las cumplen y qué proporción representan, con dos bases a elegir: el universo propio de cada condición o la población total.',
    purpose: 'compare',
    inputs: [
      {
        name: 'conditions',
        label: 'Condiciones',
        help: 'Qué se cuenta: variables de sí o no, o condiciones armadas con los valores o el rango de otra variable.',
        roles: ['dichotomous'],
        optional: false,
        multiple: { min: 1, max: 6 },
      },
      group('Calcula la proporción en cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: 'conditions',
  },
  {
    id: 'distribution',
    version: 2,
    contract: 'distribucion@2',
    name: 'Distribución de la población',
    description:
      'Cuántas unidades hay en cada categoría de una variable y qué parte del total representa cada una.',
    purpose: 'part_of_whole',
    inputs: [
      {
        name: 'variable',
        label: 'Variable',
        help: 'La variable cuyas categorías se reparten. Sólo se ofrecen variables con categorías.',
        roles: ['category', 'ordinal', 'dichotomous', 'geographic'],
        optional: false,
        maxCategories: 30,
      },
      group('Reparte la población dentro de cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: 'variable',
  },
  {
    id: 'weighted_mean',
    version: 2,
    contract: 'promedio_ponderado@2',
    name: 'Promedio',
    description:
      'El valor promedio de una medida, ponderado por el factor de expansión, en total o para cada grupo.',
    purpose: 'compare',
    inputs: [
      {
        name: 'measure',
        label: 'Medida',
        help: 'Una cantidad, como la edad. Nunca un código.',
        roles: ['measure'],
        optional: false,
      },
      group('Calcula el promedio en cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: null,
  },
  {
    id: 'ratio',
    version: 1,
    contract: 'razon@1',
    name: 'Razón',
    description:
      'Compara dos poblaciones con un cociente: cuántas unidades cumplen la condición del numerador por cada 100 que cumplen la del denominador. Trae razones con nombre, como la relación hombres-mujeres o la razón de dependencia, y permite armar cualquier otra.',
    purpose: 'compare',
    inputs: [
      side('numerator', 'Numerador', 'La población que se compara. Si hay varias condiciones, se cumplen todas a la vez.'),
      side('denominator', 'Denominador', 'La población contra la que se compara: «por cada 100 de…».'),
      group('Calcula la razón en cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: 'numerator',
  },
  {
    id: 'combinations',
    version: 1,
    contract: 'combinaciones@1',
    name: 'Combinaciones de condiciones',
    description:
      'Reparte la población entre todas las combinaciones de dos a cuatro condiciones de sí o no (por ejemplo, habla lengua indígena y se considera indígena: las dos, sólo una o ninguna). Agrega quién cumple al menos una y quién cumple todas.',
    purpose: 'part_of_whole',
    inputs: [
      {
        name: 'conditions',
        label: 'Condiciones',
        help: 'Preguntas de sí o no que se cruzan entre sí. Con dos salen cuatro combinaciones; con tres, ocho; con cuatro, dieciséis.',
        roles: ['dichotomous'],
        optional: false,
        multiple: { min: 2, max: 4 },
      },
      group('Reparte la población dentro de cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: 'conditions',
  },
  {
    id: 'gap',
    version: 1,
    contract: 'brecha@1',
    name: 'Brecha',
    description:
      'La diferencia entre dos grupos en una proporción (en puntos porcentuales) o en un promedio (en unidades de la medida), y cuántas veces es una cifra la otra, con el error de la diferencia. Por ejemplo, el analfabetismo de quienes hablan lengua indígena frente a quienes no la hablan.',
    purpose: 'compare',
    inputs: [
      {
        name: 'conditions',
        label: 'Condición',
        help: 'Qué proporción se compara: quienes cumplen una condición, armada con los valores o el rango de una variable.',
        roles: ['dichotomous'],
        optional: false,
        multiple: { min: 1, max: 1 },
      },
      {
        name: 'measure',
        label: 'Medida',
        help: 'Qué promedio se compara. Una cantidad, como la edad. Nunca un código.',
        roles: ['measure'],
        optional: true,
      },
      {
        name: 'compare',
        label: 'Comparar',
        help: 'La variable de donde salen los dos grupos.',
        roles: ['dichotomous', 'category', 'ordinal'],
        optional: true,
      },
      group('Calcula la brecha en cada grupo, además del total.'),
      breakdowns,
    ],
    missingInput: 'conditions',
  },
];

export function findTemplate(id: string): TemplateDefinition | null {
  return TEMPLATES.find((t) => t.id === id) ?? null;
}

/** A column a selector can offer. */
export interface InputOption {
  column: string;
  label: string;
  role: VariableRole;
  categoryCount: number | null;
  hasMissingCodes: boolean;
  universe: string | null;
  /** The column it is read from: the groups of a measure cannot split that same measure. */
  origin: string;
  /** Only in a yes/no variable: the code of its "yes" and how to say it. */
  yes?: { code: string; label: string };
}

/** A variable a condition can be written with: some of its categories or, in a measure, ranges. */
export interface ConditionVariable {
  column: string;
  label: string;
  role: VariableRole;
  universe: string | null;
  unit: string | null;
  /** Records without an answer can be left out or counted in its base. */
  hasMissingCodes: boolean;
  /** Its valid answers in catalog order; empty in a measure. */
  categories: { code: string; label: string }[];
}

export interface TemplateListing {
  id: TemplateId;
  version: number;
  contract: string;
  name: string;
  description: string;
  compatible: boolean;
  /** Why it cannot be used with this resource (`code` for the web, `message` in English). */
  reason: { code: string; message: string } | null;
  /** `variables`: only in the inputs that take conditions, and in the two groups of a gap. */
  inputs: (InputSpec & {
    options: InputOption[];
    /** What it would offer if the edition had it: variables only other editions have. */
    notInEdition: Pick<InputOption, 'column' | 'label'>[];
    variables?: ConditionVariable[];
  })[];
  missing: {
    input: NonNullable<TemplateDefinition['missingInput']>;
    options: MissingChoice[];
    default: MissingChoice;
  } | null;
  /** Only in a ratio: those with a name this edition can compute, with their two parts. */
  presets?: PresetListing[];
  /** Only in the combinations: the sets of conditions with a name this edition can compute. */
  combinations?: CombinationListing[];
  /** Only in a gap: those with a name this edition can compute. */
  gaps?: GapListing[];
}

export interface GapListing
  extends Pick<GapPreset, 'id' | 'name' | 'definition' | 'mode' | 'conditions' | 'measure' | 'compare' | 'criterion'> {
  /** Every variable of the file it uses: none can also split the result. */
  columns: string[];
}

export interface CombinationListing {
  id: string;
  name: string;
  definition: string;
  conditions: ConditionInput[];
  /** The population it is about; it takes no other. */
  criterion: CriterionId | null;
}

export interface PresetListing {
  id: string;
  name: string;
  definition: string;
  numerator: ConditionInput[];
  denominator: ConditionInput[];
  /** Whether it can be limited to a criterion, and the one it starts with (`null`: none). */
  takesCriterion: boolean;
  criterion: CriterionId | null;
}

/** The ratios with a name, written for the whole population. */
function presetListing(metadata: VariableMetadata): PresetListing[] {
  const criteria = availableCriteria(metadata).map((c) => c.id);
  const whole = (conditions: ConditionInput[]) =>
    conditions.map((c) =>
      typeof c === 'string' || !c.etiqueta ? c : { ...c, etiqueta: c.etiqueta.replaceAll(START_AGE, '0') });
  return availablePresets(metadata).map(({ id, name, definition, numerator, denominator, criterion }) => ({
    id,
    name,
    definition,
    numerator: whole(numerator),
    denominator: whole(denominator),
    takesCriterion: criterion !== null,
    criterion: criterion !== null && criteria.includes(criterion) ? criterion : null,
  }));
}

/**
 * Whether `column` has more categories than `input` takes. A place has no limit as a group: a map
 * of every municipality must not depend on whether their catalog is loaded.
 */
export function overCategoryLimit(input: InputSpec, column: VariableMetadataColumn): boolean {
  if (input.maxCategories === undefined) return false;
  if (input.name === 'group' && column.role === 'geographic') return false;
  return (column.categories?.length ?? 0) > input.maxCategories;
}

/** The columns of `metadata` an input can take. */
export function inputOptions(input: InputSpec, metadata: VariableMetadata): InputOption[] {
  return metadata.columns
    .filter((c) => input.roles.includes(c.role))
    .filter((c) => input.name !== 'breakdowns' || (c.categories?.length ?? 0) > 0)
    .filter((c) => !overCategoryLimit(input, c))
    .map((c) => ({
      column: c.name,
      label: c.label,
      role: c.role,
      categoryCount: c.categories?.length ?? null,
      hasMissingCodes: hasMissing(c),
      universe: c.universe ?? null,
      origin: origin(c),
      ...(c.role === 'dichotomous' && c.positiveValue !== undefined
        ? { yes: { code: c.positiveValue, label: yesLabel(c) } }
        : {}),
    }));
}

const hasMissing = (c: VariableMetadataColumn) => (c.missingCodes?.length ?? 0) > 0;

/** The variables two groups can come from: those with two valid answers or more, groups of a measure too. */
function comparedVariables(input: InputSpec, metadata: VariableMetadata): ConditionVariable[] {
  return metadata.columns
    .filter((c) => input.roles.includes(c.role))
    .map((c) => describe(c, answers(c)))
    .filter((c) => c.categories.length > 1);
}

const describe = (c: VariableMetadataColumn, categories: ConditionVariable['categories']): ConditionVariable => ({
  column: c.name,
  label: c.label,
  role: c.role,
  universe: c.universe ?? null,
  unit: c.unit ?? null,
  hasMissingCodes: hasMissing(c) || emptyIsMissing(c),
  categories,
});

/** The variables of the file a condition can be written with. Groups of a measure go as ranges of it. */
function conditionVariables(metadata: VariableMetadata): ConditionVariable[] {
  return metadata.columns
    .filter((c) => CONDITION_ROLES.includes(c.role) && c.cutFrom === undefined)
    .map((c) => describe(c, c.role === 'measure' ? [] : (c.categories ?? []).filter((k) => !c.missingCodes?.includes(k.code))))
    .filter((c) => c.role === 'measure' || c.categories.length > 0);
}

function combinationListing(metadata: VariableMetadata): CombinationListing[] {
  return availableCombinations(metadata).map(({ id, name, definition, conditions, criterion }) => ({
    id, name, definition, conditions, criterion,
  }));
}

function gapListing(metadata: VariableMetadata): GapListing[] {
  return availableGaps(metadata).map((preset) => {
    const { id, name, definition, mode, conditions, measure, compare, criterion } = preset;
    return { id, name, definition, mode, conditions, measure, compare, criterion, columns: gapPresetColumns(preset, metadata) };
  });
}

/** Every template, with what it needs and whether this resource has it (section 2.3, step 1). */
export function listTemplates(metadata: VariableMetadata | null): TemplateListing[] {
  return TEMPLATES.map((t) => {
    const inputs = t.inputs.map((input) => ({
      ...input,
      options: metadata ? inputOptions(input, metadata) : [],
      notInEdition: metadata
        ? inputOptions(input, { ...metadata, columns: metadata.notInEdition }).map(({ column, label }) => ({ column, label }))
        : [],
      // A combination takes only the "yes" of yes/no variables, which are in `options`.
      ...(CONDITION_INPUTS.includes(input.name) && t.id !== 'combinations' ? { variables: metadata ? conditionVariables(metadata) : [] } : {}),
      ...(input.name === 'compare' ? { variables: metadata ? comparedVariables(input, metadata) : [] } : {}),
    }));
    let reason: TemplateListing['reason'] = null;
    if (!metadata) {
      reason = {
        code: 'template_no_metadata',
        message:
          'This resource has no source metadata from the harmonizer, so no template can use it. Save it again from the harmonizer.',
      };
    } else if (metadata.design === 'sample' && !metadata.columns.some((c) => c.role === 'weight')) {
      reason = {
        code: 'template_factor_required',
        message: 'This source is a sample and has no expansion factor declared.',
      };
    } else {
      const lacking = inputs.find((i) => !i.optional && i.options.length < (i.multiple?.min ?? 1) && !i.variables?.length);
      if (lacking) {
        reason = {
          code: 'template_input_unavailable',
          message: `No variable of this resource can be used as "${lacking.name}".`,
        };
      }
    }
    return {
      id: t.id,
      version: t.version,
      contract: t.contract,
      name: t.name,
      description: t.description,
      compatible: reason === null,
      reason,
      inputs,
      missing: t.missingInput ? { input: t.missingInput, options: ['exclude', 'include'], default: 'exclude' } : null,
      ...(t.id === 'ratio' ? { presets: metadata ? presetListing(metadata) : [] } : {}),
      ...(t.id === 'gap' ? { gaps: metadata ? gapListing(metadata) : [] } : {}),
      ...(t.id === 'combinations' ? { combinations: metadata ? combinationListing(metadata) : [] } : {}),
    };
  });
}
