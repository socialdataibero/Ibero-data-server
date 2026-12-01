import type { Prisma } from '@prisma/client';

/** Orders of `GET /harmonizer/surveys`. An unknown value falls back to `name-asc`, as in other lists. */
export const SURVEY_SORTS = ['name-asc', 'name-desc', 'recent', 'editions-desc'] as const;
export type SurveySort = (typeof SURVEY_SORTS)[number];

/**
 * Mapping status of a whole survey, the same rule as the web's summary badge: `unmapped` if an
 * edition has no mapped column; otherwise `partial` if an edition maps only some of its columns;
 * otherwise `complete`. `empty` is a survey without editions.
 */
export const SURVEY_STATUSES = ['unmapped', 'partial', 'complete', 'empty'] as const;
export type SurveyStatus = (typeof SURVEY_STATUSES)[number];

/** `organizationId=none` asks for the surveys created before ownership (no organization). */
export const NO_ORGANIZATION = 'none';

export function parseSurveySort(value: string | undefined): SurveySort {
  return (SURVEY_SORTS as readonly string[]).includes(value ?? '') ? (value as SurveySort) : 'name-asc';
}

/** The values of a comma-separated parameter (`a,b`; a repeated parameter arrives the same way), trimmed. */
export function listParam(value: string | undefined): string[] {
  return [...new Set((value ?? '').split(',').map((v) => v.trim()).filter(Boolean))];
}

/** The known statuses of a comma-separated list; an unknown one filters nothing, like an unknown sort. */
export function parseSurveyStatuses(value: string | undefined): SurveyStatus[] {
  return listParam(value).filter((v): v is SurveyStatus => (SURVEY_STATUSES as readonly string[]).includes(v));
}

/**
 * Free-text search: survey name, description, short name and organization name, and the name of
 * any edition, ignoring case. A four-digit number also finds the surveys with an edition of that year.
 */
export function surveySearchWhere(q: string | undefined): Prisma.HarmonizerSurveyWhereInput | undefined {
  const term = (q ?? '').trim();
  if (!term) return undefined;
  const contains = { contains: term, mode: 'insensitive' as const };
  const or: Prisma.HarmonizerSurveyWhereInput[] = [
    { name: contains },
    { description: contains },
    { shortName: contains },
    { organization: { name: contains } },
    { datasets: { some: { name: contains } } },
  ];
  if (/^\d{4}$/.test(term)) or.push({ datasets: { some: { year: Number(term) } } });
  return { OR: or };
}

/** The surveys of any of the organizations of a comma-separated list; `none` adds those without one. */
export function organizationWhere(
  organizationIds: string | undefined,
): Prisma.HarmonizerSurveyWhereInput | undefined {
  const values = listParam(organizationIds);
  if (values.length === 0) return undefined;
  const ids = values.filter((v) => v !== NO_ORGANIZATION);
  const or: Prisma.HarmonizerSurveyWhereInput[] = [];
  if (ids.length > 0) or.push({ organizationId: { in: ids } });
  if (values.includes(NO_ORGANIZATION)) or.push({ organizationId: null });
  return or.length === 1 ? or[0] : { OR: or };
}

/** Per survey with editions: whether one has no mapped column, and whether one maps only some. */
export interface SurveyMappingFlags {
  surveyId: string;
  hasUnmapped: boolean;
  hasPartial: boolean;
}

export function surveyMappingStatus(flags: Omit<SurveyMappingFlags, 'surveyId'>): Exclude<SurveyStatus, 'empty'> {
  if (flags.hasUnmapped) return 'unmapped';
  return flags.hasPartial ? 'partial' : 'complete';
}

/** The surveys in any of the statuses, given the flags of every survey with editions. */
export function statusWhere(
  statuses: SurveyStatus[],
  flags: SurveyMappingFlags[],
): Prisma.HarmonizerSurveyWhereInput | undefined {
  if (statuses.length === 0) return undefined;
  const or: Prisma.HarmonizerSurveyWhereInput[] = [];
  const withEditions = statuses.filter((s) => s !== 'empty');
  if (withEditions.length > 0) {
    or.push({
      id: { in: flags.filter((f) => withEditions.includes(surveyMappingStatus(f))).map((f) => f.surveyId) },
    });
  }
  if (statuses.includes('empty')) or.push({ datasets: { none: {} } });
  return or.length === 1 ? or[0] : { OR: or };
}

/** Prisma order of the sorts the database can do; `recent` is sorted by `byRecentUpload`. */
export function surveyOrderBy(
  sort: Exclude<SurveySort, 'recent'>,
): Prisma.HarmonizerSurveyOrderByWithRelationInput[] {
  switch (sort) {
    case 'name-desc':
      return [{ name: 'desc' }];
    case 'editions-desc':
      return [{ datasets: { _count: 'desc' } }, { name: 'asc' }];
    default:
      return [{ name: 'asc' }];
  }
}

export interface SurveyActivity {
  id: string;
  name: string;
  createdAt: Date;
  /** Upload time of its newest edition; null without editions. */
  lastUploadAt: Date | null;
}

/**
 * `recent`: the survey whose newest edition was uploaded last comes first; a survey without
 * editions counts from its creation. Ties go by name.
 */
export function byRecentUpload(a: SurveyActivity, b: SurveyActivity): number {
  const time = (s: SurveyActivity) => (s.lastUploadAt ?? s.createdAt).getTime();
  return time(b) - time(a) || a.name.localeCompare(b.name);
}
