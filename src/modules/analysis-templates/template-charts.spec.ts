import { describe, expect, it } from 'vitest';
import { cutColumn } from './measure-cuts.js';
import { chartsFor, type ChartFacts, type ChartId } from './template-charts.js';
import { TEMPLATE_IDS, type TemplateId } from './template-catalog.js';

/** A sample with its design, without group or breakdowns. */
const FACTS: ChartFacts = {
  groups: null,
  breakdowns: [],
  series: 1,
  pair: false,
  intervals: true,
  fiveYearAges: false,
  twoGroups: false,
  states: null,
};
const BY_SEX = { breakdowns: [2], pair: true };
const STATES = { groups: 32 };
/** The same, in an edition with the borders of its states. */
const WITH_MAP = { ...STATES, states: 'group' as const };

/** What each analysis offers, the recommended first and then the others, as the page lists them. */
const offer = (template: TemplateId, facts: Partial<ChartFacts>) => {
  const { recommended, compatible } = chartsFor(template, {
    ...FACTS,
    ...facts,
  });
  return [recommended, compatible.filter((c) => !recommended.includes(c))];
};

describe('charts of each template', () => {
  it.each<[string, TemplateId, Partial<ChartFacts>, ChartId[], ChartId[]]>([
    [
      'one condition',
      'proportion',
      {},
      ['numero_destacado'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'three conditions',
      'proportion',
      { series: 3 },
      ['barras_horizontales'],
      ['tabla', 'numero_destacado'],
    ],
    [
      '11 places',
      'proportion',
      { groups: 11 },
      ['barras_horizontales'],
      ['tabla', 'puntos_intervalo', 'mancuernas'],
    ],
    [
      '32 places: over the limits of bars, intervals and dumbbells',
      'proportion',
      STATES,
      ['lollipop'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'only a breakdown',
      'proportion',
      BY_SEX,
      ['barras_horizontales'],
      ['tabla', 'puntos_intervalo'],
    ],
    [
      'a census has no intervals',
      'proportion',
      { groups: 11, intervals: false },
      ['barras_horizontales'],
      ['tabla', 'mancuernas'],
    ],

    [
      'a variable',
      'distribution',
      { series: 5 },
      ['barras_horizontales'],
      ['tabla'],
    ],
    [
      'five-year ages by sex',
      'distribution',
      { series: 18, fiveYearAges: true, ...BY_SEX },
      ['piramide', 'barras_horizontales'],
      ['tabla', 'barras_apiladas_100'],
    ],
    [
      'five-year ages by sex and place',
      'distribution',
      { series: 18, fiveYearAges: true, groups: 11, ...BY_SEX },
      ['barras_apiladas_100'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'five-year ages by sex and area',
      'distribution',
      { series: 18, fiveYearAges: true, breakdowns: [2, 2], pair: true },
      ['barras_horizontales'],
      ['tabla', 'barras_apiladas_100'],
    ],
    [
      'a variable by place',
      'distribution',
      { series: 5, groups: 11 },
      ['barras_apiladas_100'],
      ['tabla', 'barras_horizontales'],
    ],

    ['a mean', 'weighted_mean', {}, ['numero_destacado'], ['tabla']],
    [
      'a mean by place',
      'weighted_mean',
      STATES,
      ['lollipop'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'a mean by place and sex',
      'weighted_mean',
      { groups: 11, ...BY_SEX },
      ['lollipop', 'mancuernas'],
      ['tabla', 'barras_horizontales', 'puntos_intervalo'],
    ],
    [
      'a mean by sex',
      'weighted_mean',
      BY_SEX,
      ['barras_horizontales'],
      ['tabla', 'puntos_intervalo'],
    ],
    [
      'a mean of 125 places',
      'weighted_mean',
      { groups: 125 },
      ['lollipop'],
      ['tabla', 'barras_horizontales'],
    ],

    ['a ratio', 'ratio', {}, ['numero_destacado'], ['tabla']],
    [
      'a ratio by place',
      'ratio',
      { groups: 11 },
      ['barras_horizontales'],
      ['tabla', 'puntos_intervalo'],
    ],
    [
      'a ratio by 32 places',
      'ratio',
      STATES,
      ['lollipop'],
      ['tabla', 'barras_horizontales'],
    ],

    [
      'two conditions',
      'combinations',
      { series: 2 },
      ['barras_horizontales'],
      ['tabla'],
    ],
    [
      'three conditions',
      'combinations',
      { series: 3 },
      ['combinaciones'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'three conditions by place',
      'combinations',
      { series: 3, groups: 32 },
      ['barras_apiladas_100'],
      ['tabla', 'barras_horizontales'],
    ],

    ['a gap', 'gap', { twoGroups: true }, ['numero_destacado'], ['tabla']],
    [
      'a gap by place',
      'gap',
      { twoGroups: true, ...STATES },
      ['mancuernas', 'diferencia_margen'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'each place against the total',
      'gap',
      STATES,
      ['diferencia_margen'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'each place against the total in a census',
      'gap',
      { ...STATES, intervals: false },
      ['barras_horizontales'],
      ['tabla'],
    ],

    [
      'a map by state',
      'proportion',
      WITH_MAP,
      ['lollipop', 'coropleta'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'the state as the variable',
      'distribution',
      { series: 32, states: 'variable' },
      ['barras_horizontales', 'coropleta'],
      ['tabla'],
    ],
    [
      'the state as the variable, by area: without a map',
      'distribution',
      { series: 32, states: 'variable', groups: 2 },
      ['barras_apiladas_100'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'a mean by state and sex',
      'weighted_mean',
      { ...WITH_MAP, ...BY_SEX },
      ['lollipop', 'coropleta'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'a ratio by state',
      'ratio',
      WITH_MAP,
      ['lollipop', 'coropleta'],
      ['tabla', 'barras_horizontales'],
    ],
    [
      'three conditions by state: the map is not one of the recommended',
      'combinations',
      { ...WITH_MAP, series: 3 },
      ['barras_apiladas_100'],
      ['tabla', 'coropleta', 'barras_horizontales'],
    ],
    [
      'a gap by state: the map is not one of the recommended',
      'gap',
      { ...WITH_MAP, twoGroups: true },
      ['mancuernas', 'diferencia_margen'],
      ['tabla', 'coropleta', 'barras_horizontales'],
    ],
  ])('%s (%s)', (_, template, facts, recommended, others) => {
    expect(offer(template, facts)).toEqual([recommended, others]);
  });

  it('always the table, and from one to three recommended among those offered', () => {
    const numbers = [null, 1, 20, 21, 30, 31, 40, 41, 2469];
    for (const template of TEMPLATE_IDS) {
      for (const groups of numbers) {
        for (const breakdowns of [[], [2], [30], [2, 30]]) {
          for (const flags of [0, 1, 2, 3, 4, 5, 6, 7]) {
            const { recommended, compatible } = chartsFor(template, {
              groups,
              breakdowns,
              series: 3,
              pair: breakdowns.includes(2),
              intervals: !!(flags & 1),
              fiveYearAges: !!(flags & 2),
              twoGroups: !!(flags & 4),
              states: groups === null ? 'variable' : 'group',
            });
            expect(compatible).toContain('tabla');
            expect(new Set(compatible).size).toBe(compatible.length);
            expect(recommended.length).toBeGreaterThan(0);
            expect(recommended.length).toBeLessThanOrEqual(3);
            expect(
              recommended.every((c) => compatible.includes(c) && c !== 'tabla'),
            ).toBe(true);
          }
        }
      }
    }
  });

  it('dumbbells of a proportion: the two bases, or two categories with one base', () => {
    expect(chartsFor('proportion', { ...FACTS, groups: 11 }).views).toEqual({
      puntos_intervalo: ['own', 'total'],
      mancuernas: ['both'],
    });
    expect(
      chartsFor('proportion', { ...FACTS, groups: 11, ...BY_SEX }).views
        .mancuernas,
    ).toEqual(['own', 'total', 'both']);
  });

  it('a map shows one base of a proportion', () => {
    expect(
      chartsFor('proportion', { ...FACTS, ...WITH_MAP }).views.coropleta,
    ).toEqual(['own', 'total']);
  });
});

it('only groups of five years make a pyramid', () => {
  const cut = (...bounds: [number, number | null][]) =>
    cutColumn(
      { name: 'EDAD', role: 'measure', label: 'Edad' },
      bounds.map(([from, to]) => ({ from, to, label: `${from}` })),
      [],
    ).fiveYearGroups;
  expect(cut([0, 4], [5, 9], [10, null])).toBe(true);
  expect(cut([15, 19], [20, 24])).toBe(true);
  expect(cut([0, 14], [15, 29], [30, null])).toBeUndefined();
  expect(cut([0, 4], [5, null], [10, 14])).toBeUndefined();
});
