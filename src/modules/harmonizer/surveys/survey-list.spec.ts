import { describe, expect, it } from 'vitest';
import {
  byRecentUpload,
  listParam,
  organizationWhere,
  parseSurveySort,
  parseSurveyStatuses,
  statusWhere,
  surveyMappingStatus,
  surveyOrderBy,
  surveySearchWhere,
  type SurveyActivity,
} from './survey-list.js';

describe('listParam', () => {
  it('splits a comma-separated value, trimmed, without blanks or repeats', () => {
    expect(listParam(' a, b,,a ')).toEqual(['a', 'b']);
    expect(listParam('')).toEqual([]);
    expect(listParam(undefined)).toEqual([]);
  });
});

describe('parseSurveySort / parseSurveyStatuses', () => {
  it('keeps known values', () => {
    expect(parseSurveySort('recent')).toBe('recent');
    expect(parseSurveyStatuses('empty,unmapped')).toEqual(['empty', 'unmapped']);
  });

  it('falls back to name-asc and drops unknown statuses', () => {
    expect(parseSurveySort(undefined)).toBe('name-asc');
    expect(parseSurveySort('year-desc')).toBe('name-asc');
    expect(parseSurveyStatuses(undefined)).toEqual([]);
    expect(parseSurveyStatuses('pending,partial')).toEqual(['partial']);
  });
});

describe('surveySearchWhere', () => {
  it('searches nothing for an empty or blank term', () => {
    expect(surveySearchWhere(undefined)).toBeUndefined();
    expect(surveySearchWhere('   ')).toBeUndefined();
  });

  it('looks for the trimmed term in the survey, its organization and its editions, ignoring case', () => {
    const contains = { contains: 'censo', mode: 'insensitive' };
    expect(surveySearchWhere('  censo ')).toEqual({
      OR: [
        { name: contains },
        { description: contains },
        { shortName: contains },
        { organization: { name: contains } },
        { datasets: { some: { name: contains } } },
      ],
    });
  });

  it('also finds an edition year for a four-digit term', () => {
    const where = surveySearchWhere('2020');
    expect(where?.OR).toContainEqual({ datasets: { some: { year: 2020 } } });
    expect(surveySearchWhere('202')?.OR).not.toContainEqual({ datasets: { some: { year: 202 } } });
  });
});

describe('organizationWhere', () => {
  it('keeps the surveys of any listed organization', () => {
    expect(organizationWhere('org-1')).toEqual({ organizationId: { in: ['org-1'] } });
    expect(organizationWhere('org-1,org-2')).toEqual({ organizationId: { in: ['org-1', 'org-2'] } });
  });

  it('reads "none" as the surveys without organization, alone or with others', () => {
    expect(organizationWhere('none')).toEqual({ organizationId: null });
    expect(organizationWhere('org-1,none')).toEqual({
      OR: [{ organizationId: { in: ['org-1'] } }, { organizationId: null }],
    });
  });

  it('filters nothing without a value', () => {
    expect(organizationWhere('')).toBeUndefined();
    expect(organizationWhere(undefined)).toBeUndefined();
  });
});

describe('surveyMappingStatus', () => {
  it('puts an edition without mapping before a partial one, like the web badge', () => {
    expect(surveyMappingStatus({ hasUnmapped: true, hasPartial: true })).toBe('unmapped');
    expect(surveyMappingStatus({ hasUnmapped: false, hasPartial: true })).toBe('partial');
    expect(surveyMappingStatus({ hasUnmapped: false, hasPartial: false })).toBe('complete');
  });
});

describe('statusWhere', () => {
  const flags = [
    { surveyId: 'a', hasUnmapped: true, hasPartial: false },
    { surveyId: 'b', hasUnmapped: false, hasPartial: true },
    { surveyId: 'c', hasUnmapped: false, hasPartial: false },
    { surveyId: 'd', hasUnmapped: true, hasPartial: true },
  ];

  it('keeps the surveys whose status is one of those asked for', () => {
    expect(statusWhere(['unmapped'], flags)).toEqual({ id: { in: ['a', 'd'] } });
    expect(statusWhere(['partial'], flags)).toEqual({ id: { in: ['b'] } });
    expect(statusWhere(['complete'], flags)).toEqual({ id: { in: ['c'] } });
    expect(statusWhere(['partial', 'complete'], flags)).toEqual({ id: { in: ['b', 'c'] } });
  });

  it('finds the surveys without editions without the flags, alone or with other statuses', () => {
    expect(statusWhere(['empty'], [])).toEqual({ datasets: { none: {} } });
    expect(statusWhere(['empty', 'complete'], flags)).toEqual({
      OR: [{ id: { in: ['c'] } }, { datasets: { none: {} } }],
    });
  });

  it('matches no survey when none has that status, and filters nothing without a status', () => {
    expect(statusWhere(['complete'], [])).toEqual({ id: { in: [] } });
    expect(statusWhere([], flags)).toBeUndefined();
  });
});

describe('surveyOrderBy', () => {
  it('orders by name, or by edition count with the name as tiebreak', () => {
    expect(surveyOrderBy('name-asc')).toEqual([{ name: 'asc' }]);
    expect(surveyOrderBy('name-desc')).toEqual([{ name: 'desc' }]);
    expect(surveyOrderBy('editions-desc')).toEqual([{ datasets: { _count: 'desc' } }, { name: 'asc' }]);
  });
});

describe('byRecentUpload', () => {
  const survey = (name: string, createdAt: string, lastUploadAt: string | null): SurveyActivity => ({
    id: name,
    name,
    createdAt: new Date(createdAt),
    lastUploadAt: lastUploadAt ? new Date(lastUploadAt) : null,
  });

  it('puts the newest upload first, counting a survey without editions from its creation', () => {
    const list = [
      survey('Vieja', '2026-01-01', '2026-02-01'),
      survey('Vacía reciente', '2026-06-01', null),
      survey('Subida ayer', '2025-01-01', '2026-11-30'),
    ];
    expect([...list].sort(byRecentUpload).map((s) => s.name)).toEqual([
      'Subida ayer',
      'Vacía reciente',
      'Vieja',
    ]);
  });

  it('breaks a tie by name', () => {
    const list = [survey('B', '2026-01-01', '2026-03-01'), survey('A', '2026-01-01', '2026-03-01')];
    expect([...list].sort(byRecentUpload).map((s) => s.name)).toEqual(['A', 'B']);
  });
});
