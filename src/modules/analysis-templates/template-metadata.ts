import { BadRequestException } from '@nestjs/common';
import { sameCanonicalName } from '../harmonizer/canonical-name.js';
import { CONCEPTS, type Concept } from '../harmonizer/variables/variable-role.js';
import { cutColumn } from './measure-cuts.js';
import type {
  SourceMetadata,
  SourceMetadataColumn,
  SourceMetadataEdition,
} from '../harmonizer/source-metadata.js';

/**
 * What the analysis templates read about one edition of a resource and its variables, built from
 * the resource's source metadata (version 2, `harmonizer/source-metadata.ts`) by
 * `templateMetadata`. Before phase 3b of the templates plan it was a second object loaded by hand
 * (`Resource.variableMetadata`); the names are those it had, so the template code did not change.
 * Labels and texts are in Spanish because they are shown to the user as they are.
 */

/** A role of a column: its use in analysis (`variable-role.ts`) or a sample design role. */
export type VariableRole = string;

export interface VariableCategory {
  code: string;
  label: string;
}

/** The records whose `column` (a number of the file) is at least `min`. */
export interface UniverseRule {
  column: string;
  min: number;
}

export interface VariableMetadataColumn {
  name: string;
  role: VariableRole;
  label: string;
  /** Codes and labels in catalog order, "not specified" ones included. */
  categories?: VariableCategory[];
  /**
   * "Not specified" codes: the question was asked and there was no answer. They are in the data
   * of variables of codes; in a measure they are already null (`missingCount` says how many).
   */
  missingCodes?: string[];
  /** Measures: cells of the edition that had a "not specified" code before becoming null. */
  missingCount?: number;
  /** Who was asked, e.g. "población de 5 años y más". An empty cell is outside it ("no aplica"). */
  universe?: string;
  /** Who was asked, when `universe` names the narrower universe of the indicator. */
  questionUniverse?: string;
  /** From what age the question is asked; the records that do not meet it are outside. */
  universeRule?: UniverseRule;
  /** The universe of the indicator, when it is narrower than the question's. Both must hold. */
  indicatorRule?: UniverseRule;
  /** Label of an empty cell when the variable is a group, e.g. "No aplica (menores de 12 años)". */
  notApplicableLabel?: string;
  /** Dichotomous: the code that counts as "yes", and how to say it. */
  positiveValue?: string;
  positiveLabel?: string;
  /** Measure: its unit, e.g. "años". */
  unit?: string;
  /** SQL that gives its value when it is not a column of the file (`cutColumn`). */
  expression?: string;
  /** Groups of a measure: the column they are cut from. */
  cutFrom?: string;
  /** Those groups are of five years each. */
  fiveYearGroups?: true;
  /** Geographic: its level as the result's `nivel` column writes it, e.g. "municipio". */
  geoLevel?: string;
}

export interface TemplateEdition {
  id: string;
  name: string | null;
  year: number | null;
}

export interface VariableMetadata {
  /** Name of the source, for notes and downloads. */
  title: string;
  /** The result's `fuente` column. */
  source: string;
  /** The result's `edicion` column: the year of the edition. */
  edition: number | null;
  design: 'census' | 'sample';
  /** Unit of analysis and its plural for texts: `person`, "personas". */
  unit: string;
  unitPlural: string;
  /** The place the edition covers, for the total row: level, code and name. */
  total: { level: string; code: string; label: string };
  columns: VariableMetadataColumn[];
  /** Those of other editions that this one does not have (`editions[].absentColumns`). */
  notInEdition: VariableMetadataColumn[];
  /** Every column of the file, described or not (a universe rule may point to any of them). */
  fileColumns: string[];
  /** The column (one of `columns`) that has each concept in this edition; see `conceptColumns`. */
  concepts: Partial<Record<Concept, string>>;
  /** The edition the analysis is about, and the other editions of the file. */
  editionInfo: TemplateEdition;
  editions: TemplateEdition[];
  /**
   * Which strata of the edition were enumerated completely: a column of the file and its codes
   * (`editions[].certainty` of the source metadata), or `null` when the edition declares none.
   */
  certainty: {
    column: string;
    codes: string[];
    /** Codes of the places the source declares without enough sample. */
    insufficientCodes?: string[];
  } | null;
  /**
   * SQL condition that keeps the rows of that edition (`_dataset` and `_year` of a survey view),
   * or `null` when the file has one edition.
   */
  rowFilter: string | null;
}

/** Territorial levels as the result tables of the proposal write them (`nivel`). */
const LEVEL_TEXT: Record<string, string> = {
  country: 'país',
  state: 'entidad',
  municipality: 'municipio',
  locality: 'localidad',
  ageb: 'ageb',
  block: 'manzana',
};

const UNIT_PLURAL: Record<string, string> = {
  person: 'personas',
  dwelling: 'viviendas',
  household: 'hogares',
};

const lit = (value: string) => `'${value.replace(/'/g, "''")}'`;

const editionOf = (e: SourceMetadata['editions'][number]): TemplateEdition => ({
  id: e.id,
  name: e.name,
  year: e.year,
});

/**
 * The edition of the analysis: the one asked for, or the only one. A file with several editions
 * needs one (`400 template_edition_required`, with the editions in `params`), and an id that is
 * not one of them is `400 template_edition_unknown`. With `pickFirst` (to list the templates),
 * the first one is taken instead of asking.
 */
export function chooseEdition(
  metadata: SourceMetadata,
  editionId: string | null | undefined,
  pickFirst: boolean,
) {
  const editions = metadata.editions;
  const params = { editions: editions.map(editionOf) };
  if (editionId) {
    const found = editions.find((e) => e.id === editionId);
    if (!found) {
      throw new BadRequestException({
        code: 'template_edition_unknown',
        message: `"${editionId}" is not an edition of this resource.`,
        params: { edition: editionId, ...params },
      });
    }
    return found;
  }
  if (editions.length === 1 || pickFirst) return editions[0] ?? null;
  throw new BadRequestException({
    code: 'template_edition_required',
    message: 'This resource has several editions: choose one for the analysis.',
    params,
  });
}

export function editionRowFilter(metadata: SourceMetadata, edition: SourceMetadataEdition): string | null {
  if (metadata.editions.length < 2 || edition.name === null || !metadata.columns.some((c) => c.name === '_dataset')) {
    return null;
  }
  const year = edition.year !== null && metadata.columns.some((c) => c.name === '_year')
    ? ` AND "_year" = ${Math.trunc(edition.year)}`
    : '';
  return `"_dataset" = ${lit(edition.name)}${year}`;
}

function column(
  c: SourceMetadataColumn,
  role: string,
  edition: SourceMetadataEdition,
): VariableMetadataColumn {
  const categories = c.categories?.map((k) => ({ code: k.code, label: k.label ?? k.code }));
  const positive = c.positiveValue
    ? c.categories?.find((k) => k.code === c.positiveValue)?.label
    : undefined;
  const missingCodes = c.missingCodesAreNull ? [] : (edition.missingCodes?.[c.name] ?? c.missingCodes);
  return {
    name: c.name,
    role,
    label: c.label ?? c.name,
    ...(categories && categories.length > 0 ? { categories } : {}),
    ...(missingCodes?.length ? { missingCodes } : {}),
    ...(c.missingCount
      ? { missingCount: c.missingCount[edition.id] ?? 0 }
      : {}),
    ...(c.universe ? { universe: c.universe } : {}),
    ...(c.universeRule ? { universeRule: c.universeRule } : {}),
    ...(c.indicatorRule ? { indicatorRule: c.indicatorRule } : {}),
    ...(c.notApplicableLabel ? { notApplicableLabel: c.notApplicableLabel } : {}),
    ...(c.positiveValue ? { positiveValue: c.positiveValue } : {}),
    ...(positive ? { positiveLabel: positive } : {}),
    ...(c.unit ? { unit: c.unit } : {}),
    ...(c.geoLevel ? { geoLevel: LEVEL_TEXT[c.geoLevel] ?? c.geoLevel } : {}),
  };
}

/**
 * The texts of a universe that a rule decides. What was written describes the question ("población
 * de 3 años y más"), so an indicator with a universe of its own is named from its rule, and so is
 * a question whose universe nobody wrote.
 */
function withRuleTexts(
  described: VariableMetadataColumn,
  columns: SourceMetadataColumn[],
  unit: string,
): VariableMetadataColumn {
  const { universeRule: asked, indicatorRule: own } = described;
  const narrower = own && !(asked?.column === own.column && asked.min >= own.min);
  const rule = narrower ? own : described.universe ? undefined : asked;
  if (!rule) return described;
  const by = columns.find((c) => c.name === rule.column);
  const name = (by?.label ?? rule.column).toLowerCase();
  const people = unit === 'person' ? 'población' : (UNIT_PLURAL[unit] ?? unit);
  const inYears = by?.unit === 'años';
  return {
    ...described,
    ...(narrower ? { questionUniverse: described.universe ?? 'toda la población' } : {}),
    universe: inYears ? `${people} de ${rule.min} años y más` : `${people} con ${name} de ${rule.min} o más`,
    notApplicableLabel:
      !narrower && described.notApplicableLabel
        ? described.notApplicableLabel
        : `No aplica (${inYears ? `menores de ${rule.min} años` : `${name} menor que ${rule.min}`} o sin dato de ${name})`,
  };
}

/**
 * The column of each concept in an edition: the one the harmonizer gave it or, in resources saved
 * without concepts, the one with that very name. A concept is not looked for by name once some
 * column of the file has it, nor in a column that has another concept.
 */
function conceptColumns(
  metadata: SourceMetadata,
  edition: SourceMetadataEdition,
  described: VariableMetadataColumn[],
): VariableMetadata['concepts'] {
  const usable = new Set(described.map((c) => c.name));
  return Object.fromEntries(
    CONCEPTS.flatMap((concept) => {
      const declared = metadata.columns.filter((c) => c.concept === concept);
      const found =
        declared.length > 1
          ? edition.concepts?.[concept]
          : (declared[0] ?? metadata.columns.find((c) => !c.concept && sameCanonicalName(c.name, concept)))?.name;
      return found && usable.has(found) ? [[concept, found]] : [];
    }),
  );
}

/**
 * What the templates read about one edition of a resource (see `VariableMetadata`), or `null` when
 * the resource has no source metadata or the edition has no design or unit (editions uploaded
 * before they were asked). Only columns with a role are described. The expansion factor is the
 * edition's (`editions[].weight`), and so are its strata of certainty (`editions[].certainty`), so
 * a survey whose editions have different factors still works one edition at a time. A file without the place it covers gets "Total" as its total row.
 */
export function templateMetadata(
  metadata: SourceMetadata | null,
  editionId?: string | null,
  options: { pickFirst?: boolean } = {},
): VariableMetadata | null {
  if (!metadata) return null;
  const edition = chooseEdition(metadata, editionId, options.pickFirst ?? false);
  if (!edition) return null;
  const design = edition.design ?? metadata.design;
  const unit = edition.unit ?? metadata.unit;
  if (!design || !unit) return null;

  const columns: VariableMetadataColumn[] = [];
  const notInEdition: VariableMetadataColumn[] = [];
  const stratum = edition.stratum !== undefined ? edition.stratum : metadata.columns.find((c) => c.role === 'stratum')?.name;
  const psu = edition.psu !== undefined ? edition.psu : metadata.columns.find((c) => c.role === 'psu')?.name;
  for (const c of metadata.columns) {
    if (c.name.startsWith('_')) continue;
    const role =
      edition.weight === c.name
        ? 'weight'
        : stratum === c.name
          ? 'stratum'
          : psu === c.name
            ? 'psu'
            : ['weight', 'stratum', 'psu'].includes(c.role ?? '') ? null : (c.role ?? null);
    if (!role) continue;
    const described = withRuleTexts(column(c, role, edition), metadata.columns, unit);
    const list = edition.absentColumns?.includes(c.name) ? notInEdition : columns;
    list.push(described);
    if (role === 'measure' && c.disaggregation?.cuts?.length) {
      list.push({
        ...cutColumn(described, c.disaggregation.cuts, metadata.columns.map((m) => m.name)),
        ...(described.universeRule ? { universeRule: described.universeRule } : {}),
        ...(described.indicatorRule ? { indicatorRule: described.indicatorRule } : {}),
        ...(described.questionUniverse ? { questionUniverse: described.questionUniverse } : {}),
      });
    }
  }
  const coverage = edition.coverage ?? metadata.total;
  return {
    title: metadata.title ?? metadata.source ?? 'Fuente',
    source: metadata.source ?? metadata.title ?? '',
    edition: edition.year,
    design,
    unit,
    unitPlural: UNIT_PLURAL[unit] ?? unit,
    total: coverage
      ? { level: LEVEL_TEXT[coverage.level] ?? coverage.level, code: coverage.code, label: coverage.label }
      : { level: 'total', code: '', label: 'Total' },
    columns,
    notInEdition,
    fileColumns: metadata.columns.map((c) => c.name),
    concepts: conceptColumns(metadata, edition, columns),
    editionInfo: editionOf(edition),
    editions: metadata.editions.map(editionOf),
    certainty:
      edition.certainty && metadata.columns.some((c) => c.name === edition.certainty!.column)
        ? edition.certainty
        : null,
    rowFilter: editionRowFilter(metadata, edition),
  };
}

export function columnOf(metadata: VariableMetadata, name: string): VariableMetadataColumn | null {
  return metadata.columns.find((c) => c.name === name) ?? null;
}

export function columnWithRole(metadata: VariableMetadata, role: VariableRole): VariableMetadataColumn | null {
  return metadata.columns.find((c) => c.role === role) ?? null;
}
