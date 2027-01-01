import type { TemplateId } from './template-catalog.js';

/**
 * Which charts an analysis offers, with the rules of the `graficas` list of each contract of the
 * second round (`plantillas_pt2`), in its order. Three steps: whether the chart is for this
 * analysis (`when`), whether it can be drawn (`rows`) and whether it is recommended. The charts of
 * the contracts that are not here yet: those of phase 4, and the map by municipality.
 */

export type ChartId =
  | 'tabla'
  | 'numero_destacado'
  | 'barras_horizontales'
  | 'lollipop'
  | 'barras_apiladas_100'
  | 'puntos_intervalo'
  | 'mancuernas'
  | 'diferencia_margen'
  | 'piramide'
  | 'combinaciones'
  | 'coropleta';

/** The editions with the borders of their states in the web app (`src/graficas/geometrias/`). */
export const MAP_YEARS = [2010, 2020];

/** What the base of a proportion can be in the page; the other templates have only one. */
type View = 'own' | 'total' | 'both';

/** What the rules ask about a result. */
export interface ChartFacts {
  /** Places or categories of the group; `null` without a group. */
  groups: number | null;
  /** Categories of each breakdown. */
  breakdowns: number[];
  /** Conditions of a proportion or of a combination, or categories of a distribution. */
  series: number;
  /** Some breakdown has exactly two categories, as the sex. */
  pair: boolean;
  /** Some figure has an interval: a sample, and with its design declared. */
  intervals: boolean;
  /** The variable is an age cut into five-year groups. */
  fiveYearAges: boolean;
  /** Only in a gap: its two groups are those of a variable, not one against the total. */
  twoGroups: boolean;
  /** The states of an edition with a map (`MAP_YEARS`): as the group or as the variable. */
  states: 'group' | 'variable' | null;
}

interface ChartRule {
  id: ChartId;
  when?(facts: ChartFacts): boolean;
  /** Most rows (places, groups or categories of a breakdown) and most `series` it takes. */
  rows?: number;
  series?: number;
  recommended?: boolean | ((facts: ChartFacts) => boolean);
  /** The bases it can show; absent, all. */
  views?(facts: ChartFacts): View[];
}

const MAX_RECOMMENDED = 3;
/** Ours before this list: with more rows than the contract says they are still drawn, not recommended. */
const WITHOUT_LIMIT: ChartId[] = [
  'barras_horizontales',
  'lollipop',
  'barras_apiladas_100',
];

const grouped = (f: ChartFacts) => f.groups !== null;
const split = (f: ChartFacts) => grouped(f) || f.breakdowns.length > 0;
/** Without a group, the rows are the categories of a breakdown. */
const rowsOf = (f: ChartFacts) => f.groups ?? Math.max(0, ...f.breakdowns);
const single = (f: ChartFacts) => !split(f);
const manyGroups = (f: ChartFacts) => (f.groups ?? 0) > 20;

const TABLE: ChartRule = { id: 'tabla' };
const NUMBER: ChartRule = { id: 'numero_destacado', when: single };
const LOLLIPOP: ChartRule = {
  id: 'lollipop',
  when: manyGroups,
  recommended: true,
};
const INTERVALS: ChartRule = {
  id: 'puntos_intervalo',
  when: (f) => split(f) && f.intervals,
  rows: 30,
};
const PAIR: ChartRule = {
  id: 'mancuernas',
  when: (f) => grouped(f) && f.pair,
  rows: 30,
};

/**
 * The contracts also ask for a source that represents each place. Nothing in the metadata says it:
 * by state the map is offered, and its figures of low precision are named below it.
 */
const MAP: ChartRule = { id: 'coropleta', when: (f) => f.states === 'group' };

const CHARTS: Record<TemplateId, ChartRule[]> = {
  proportion: [
    TABLE,
    NUMBER,
    // Without a group or breakdowns there is a bar per condition, and one alone compares nothing.
    {
      id: 'barras_horizontales',
      rows: 20,
      recommended: (f) => split(f) || f.series > 1,
    },
    LOLLIPOP,
    { ...INTERVALS, views: () => ['own', 'total'] },
    {
      ...PAIR,
      when: grouped,
      views: (f) => (f.pair ? ['own', 'total', 'both'] : ['both']),
    },
    { ...MAP, recommended: true, views: () => ['own', 'total'] },
  ],
  distribution: [
    TABLE,
    {
      id: 'piramide',
      when: (f) =>
        !grouped(f) && f.fiveYearAges && f.breakdowns.length === 1 && f.pair,
      series: 21,
      recommended: true,
    },
    { id: 'barras_horizontales', when: (f) => !grouped(f), recommended: true },
    {
      id: 'barras_apiladas_100',
      when: split,
      rows: 30,
      series: 8,
      recommended: true,
    },
    {
      ...MAP,
      when: (f) => !grouped(f) && f.states === 'variable',
      recommended: true,
    },
    // Not in the contract: one panel per category, as the page already had.
    { id: 'barras_horizontales', when: grouped },
  ],
  weighted_mean: [
    TABLE,
    NUMBER,
    { ...LOLLIPOP, when: grouped, rows: 40 },
    { id: 'barras_horizontales', when: split, rows: 20 },
    INTERVALS,
    { ...PAIR, recommended: true },
    { ...MAP, recommended: true },
  ],
  ratio: [
    TABLE,
    { ...NUMBER, recommended: true },
    { id: 'barras_horizontales', when: split, rows: 20, recommended: true },
    LOLLIPOP,
    INTERVALS,
    PAIR,
    { ...MAP, recommended: true },
  ],
  combinations: [
    TABLE,
    {
      id: 'combinaciones',
      when: (f) => !grouped(f) && f.series >= 3,
      recommended: true,
    },
    { id: 'barras_horizontales', when: (f) => !grouped(f) },
    { id: 'barras_apiladas_100', when: split, recommended: true },
    MAP,
    { id: 'barras_horizontales', when: grouped },
  ],
  gap: [
    TABLE,
    NUMBER,
    {
      id: 'mancuernas',
      when: (f) => split(f) && f.twoGroups,
      rows: 40,
      recommended: true,
    },
    {
      id: 'diferencia_margen',
      when: (f) => split(f) && f.intervals,
      rows: 40,
      recommended: true,
    },
    MAP,
    // Not in the contract: the only chart of a group against the total in a census, without margin.
    { id: 'barras_horizontales', when: split },
  ],
};

export interface ChartOffer {
  /** From one to three, the first to start with. */
  recommended: ChartId[];
  /** Every chart that can be drawn, those included; the table is always one. */
  compatible: ChartId[];
  /** Only the charts that cannot show every base of a proportion. */
  views: Partial<Record<ChartId, View[]>>;
}

export function chartsFor(template: TemplateId, facts: ChartFacts): ChartOffer {
  const fits = (rule: ChartRule) =>
    rowsOf(facts) <= (rule.rows ?? Infinity) &&
    facts.series <= (rule.series ?? Infinity);
  const offered = CHARTS[template].filter(
    (rule) =>
      (rule.when?.(facts) ?? true) &&
      (fits(rule) || WITHOUT_LIMIT.includes(rule.id)),
  );
  const recommended = offered
    .filter(
      (rule) =>
        fits(rule) &&
        (typeof rule.recommended === 'function'
          ? rule.recommended(facts)
          : rule.recommended),
    )
    .map((rule) => rule.id)
    .slice(0, MAX_RECOMMENDED);
  const compatible = offered.map((rule) => rule.id);
  return {
    recommended: recommended.length
      ? recommended
      : [compatible.find((id) => id !== 'tabla') ?? 'tabla'],
    compatible,
    views: Object.fromEntries(
      offered.flatMap((rule) =>
        rule.views ? [[rule.id, rule.views(facts)]] : [],
      ),
    ),
  };
}
