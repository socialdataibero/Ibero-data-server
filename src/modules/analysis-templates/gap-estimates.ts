import { stratumVarianceSql, type RatioQuery } from '../analysis/standard-error.js';

export interface GapQuery extends Pick<RatioQuery, 'weight' | 'stratum' | 'psu' | 'certainty' | 'y' | 'x'> {
  /** Group (if any), followed by the breakdowns to split by, in result order. */
  keys: string[];
  /** The first key is the group: the total of its categories is also given. */
  grouped: boolean;
  /**
   * Which of the two groups a row is in: 'A', 'B' or NULL. `null`: each category of the first key
   * against the total that contains it.
   */
  side: string | null;
}

export interface GapSideEstimate {
  y: number;
  x: number;
  cases: number;
  se: number | null;
}

export interface GapEstimate {
  /** One per key of the query; `null` when it is rolled up («Todos»), `''` an empty cell. */
  keys: (string | null)[];
  a: GapSideEstimate;
  b: GapSideEstimate;
  /** Standard error of A − B, and of ln(A / B) when both figures are positive. */
  seDifference: number | null;
  seLogRatio: number | null;
  /** Some record of the file has no stratum or PSU, so there are no errors. */
  missingDesign: boolean;
}

/** Below this part of the two variances, what is left after the covariance is rounding noise. */
const CANCELLED = 1e-12;

/**
 * Two ratios Y/X of the same sample and the standard error of their difference and of their
 * quotient, in every combination of the keys and, with a group, in the total of its categories.
 *
 * A and B share PSUs, so their errors are not independent: Var(A − B) = Var(A) + Var(B) − 2 Cov(A, B),
 * each part with the rules of `standard-error.ts` (Taylor linearization, n_h of the whole file,
 * centered single PSUs, certainty strata at 0). It is the same as subtracting the linearized values
 * in every PSU before squaring. For the logarithm of the quotient each linearized value is first
 * divided by its figure.
 *
 * The file is summed by domain and PSU, with A and B side by side in one row; against the total,
 * B is the domain with the group rolled up. Each combination of breakdowns is its own query: with
 * three of them the sums by PSU of all the marginal totals do not fit together in the memory of one.
 */
export function gapEstimatesSql(query: GapQuery): string {
  const keys = query.keys.map((_, i) => `_k${i}`);
  const design = query.stratum !== null && query.psu !== null;
  if ((query.stratum === null) !== (query.psu === null)) {
    throw new Error('gapEstimatesSql: give both the stratum and the PSU, or neither.');
  }
  if (query.side === null && !query.grouped) {
    throw new Error('gapEstimatesSql: comparing with the total needs a group.');
  }
  const pair = query.side !== null;
  const certainty = design ? query.certainty : null;
  const weight = query.weight ? `CAST(${query.weight} AS DOUBLE)` : '1.0';
  const cluster = design ? ['_h', '_u'] : [];
  const domain = ['_mask', ...keys];
  const by = domain.join(', ');
  const of = (alias: string, columns = domain) => columns.map((k) => `${alias}.${k}`).join(', ');
  const same = (one: string, other: string) => domain.map((k) => `${one}.${k} = ${other}.${k}`).join(' AND ');
  // Against the total every sum is of `a`, and `b` is the domain with the group rolled up.
  const sides = pair ? (['a', 'b'] as const) : (['a'] as const);
  const sums = (each: (s: 'a' | 'b') => string) => sides.map(each).join(', ');
  const groupBit = 2 ** (keys.length - 1);
  const total = (alias: string) => `(${alias}._mask & ${groupBit}) <> 0`;
  const partner = (a: string, b: string) =>
    [`(${a}._mask | ${groupBit}) = ${b}._mask`, ...keys.slice(1).map((k) => `${a}.${k} = ${b}.${k}`)].join(' AND ');

  const grouped = (columns: string[]) =>
    `SELECT ${keys.length ? `GROUPING_ID(${keys.join(', ')})` : '0'} AS _mask,
      ${[...keys.map((k) => `COALESCE(${k}, '') AS ${k}`), ...columns].map((c) => `${c}, `).join('')}
      ${sums((s) => `SUM(_y${s}) AS _y${s}, SUM(_x${s}) AS _x${s}, SUM(_cases${s}) AS _cases${s}`)}
    FROM leaf WHERE _any GROUP BY GROUPING SETS (${[keys, ...(query.grouped ? [keys.slice(1)] : [])].map((split) => `(${[...split, ...columns].join(', ')})`).join(', ')})`;
  const linearized = (s: 'a' | 'b') =>
    `CASE WHEN t._x${s} > 0 THEN (c._y${s} - t._y${s} / t._x${s} * c._x${s}) / t._x${s} ELSE 0 END AS _z${s}`;
  const variance = (s: 'a' | 'b') => `SUM(${stratumVarianceSql(`_s${s}${s}`, `_s${s}`)}) AS _var${s}`;
  const sampled = (s: 'a' | 'b') => `COALESCE(SUM(_x${s}) FILTER (WHERE NOT _certain), 0) AS _xs${s}`;

  const designCtes = design
    ? `,
  units AS (
    SELECT _h, _u${certainty ? ', BOOL_OR(_cert) AS _cert, BOOL_AND(_unit_weight) AS _unit_weight' : ''}
    FROM leaf GROUP BY _h, _u
  ),
  strata AS (
    SELECT _h, COUNT(_u)::DOUBLE AS _nh, ${certainty ? 'BOOL_OR(_cert) OR BOOL_AND(_unit_weight)' : 'false'} AS _certain
    FROM units GROUP BY _h
  ),
  design AS (SELECT EXISTS(SELECT 1 FROM units WHERE _h IS NULL OR _u IS NULL) AS _missing_design),
  z AS (
    SELECT ${of('c')}, c._h, c._u, ${sums((s) => `c._x${s}, ${linearized(s)}`)}
    FROM (${grouped(cluster)}) c JOIN totals t ON ${same('t', 'c')}
    WHERE ${sums((s) => `c._x${s} > 0`).replaceAll(', ', ' OR ')}
  ),
  s AS (
    SELECT ${of('z')}, z._h, ANY_VALUE(n._nh) AS _nh, ANY_VALUE(n._certain) AS _certain,
      ${sums((s) => `SUM(_x${s}) AS _x${s}, SUM(_z${s}) AS _s${s}, SUM(_z${s} * _z${s}) AS _s${s}${s}`)}
      ${pair ? ', SUM(_za * _zb) AS _sab' : ''}
    FROM z JOIN strata n ON z._h = n._h GROUP BY ${of('z')}, z._h
  ),
  v AS (
    SELECT ${by}, ${sums((s) => `${variance(s)}, ${sampled(s)}`)}
      ${pair ? `, SUM(${stratumVarianceSql('_sab', '_sa', '_sb')}) AS _cov` : ''}
    FROM s GROUP BY ${by}
  )${
    pair
      ? ''
      : `,
  shared AS (
    SELECT ${of('a')}, a._h, SUM(a._za * b._za) AS _sab
    FROM z a JOIN z b ON a._h = b._h AND a._u = b._u AND ${partner('a', 'b')}
    WHERE NOT ${total('a')} AND ${total('b')} GROUP BY ${of('a')}, a._h
  ),
  cov AS (
    SELECT ${by}, SUM(${stratumVarianceSql('_sab', '_sa', '_sb')}) AS _cov
    FROM (
      SELECT ${of('a')}, a._nh, a._certain, a._sa, b._sa AS _sb, COALESCE(p._sab, 0) AS _sab
      FROM s a JOIN s b ON a._h = b._h AND ${partner('a', 'b')}
      LEFT JOIN shared p ON ${same('p', 'a')} AND p._h = a._h
      WHERE NOT ${total('a')} AND ${total('b')}
    ) GROUP BY ${by}
  )`
  }`
    : '';

  const figures = (s: 'a' | 'b', t: string, v: string, from: 'a' | 'b') =>
    `${t}._y${from} AS _y${s}, ${t}._x${from} AS _x${s}, ${t}._cases${from} AS _cases${s}` +
    (design ? `, COALESCE(${v}._var${from}, 0) AS _var${s}, COALESCE(${v}._xs${from}, 0) AS _xs${s}` : '');
  const variances = (t: string, v: string) => (design ? ` LEFT JOIN v ${v} ON ${same(v, t)}` : '');
  const pairs = pair
    ? `SELECT ${of('t')}, ${figures('a', 't', 'v', 'a')}, ${figures('b', 't', 'v', 'b')}${design ? ', v._cov' : ''}
    FROM totals t${variances('t', 'v')}`
    : `SELECT ${of('t')}, ${figures('a', 't', 'v', 'a')}, ${figures('b', 'w', 'vw', 'a')}${design ? ', cov._cov' : ''}
    FROM totals t JOIN totals w ON ${total('w')} AND ${partner('t', 'w')}
      ${variances('t', 'v')}${variances('w', 'vw')}${design ? ` LEFT JOIN cov ON ${same('cov', 't')}` : ''}
    WHERE NOT ${total('t')}`;

  // With a declaration, a figure whose base was enumerated completely has no sampling error.
  const seOf = (s: 'a' | 'b') =>
    `CASE WHEN _missing_design OR _x${s} = 0${certainty ? ` OR _xs${s} = 0` : ''} THEN NULL ELSE SQRT(GREATEST(_var${s}, 0)) END`;
  const seOfBoth = (a: string, b: string, both: string, when = '') =>
    `CASE WHEN _missing_design OR _xa = 0 OR _xb = 0${when}${certainty ? ' OR (_xsa = 0 AND _xsb = 0)' : ''} THEN NULL
      WHEN ${a} + ${b} - 2 * ${both} <= ${CANCELLED} * (${a} + ${b}) THEN 0
      ELSE SQRT(${a} + ${b} - 2 * ${both}) END`;
  const [ra, rb] = ['(_ya / _xa)', '(_yb / _xb)'];
  const errors = design
    ? `${seOf('a')} AS _sea, ${seOf('b')} AS _seb,
      ${seOfBoth('_vara', '_varb', 'COALESCE(_cov, 0)')} AS _se_difference,
      ${seOfBoth(`_vara / (${ra} * ${ra})`, `_varb / (${rb} * ${rb})`, `COALESCE(_cov, 0) / (${ra} * ${rb})`, ' OR _ya <= 0 OR _yb <= 0')} AS _se_log`
    : 'NULL::DOUBLE AS _sea, NULL::DOUBLE AS _seb, NULL::DOUBLE AS _se_difference, NULL::DOUBLE AS _se_log';
  const inSide = (s: 'a' | 'b') => (pair ? `_side = '${s.toUpperCase()}'` : 'true');

  return `WITH projected AS (
    SELECT ${[
      ...query.keys.map((expr, i) => `COALESCE(CAST(${expr} AS VARCHAR), '') AS ${keys[i]}`),
      `${query.side ?? 'NULL'} AS _side`,
      `${weight} AS _w`,
      `COALESCE(CAST((${query.y}) AS DOUBLE), 0) AS _yv`,
      `COALESCE((${query.x}), false) AS _in`,
      ...(design ? [`CAST(${query.stratum} AS VARCHAR) AS _h`, `CAST(${query.psu} AS VARCHAR) AS _u`] : []),
      ...(certainty ? [`COALESCE((${certainty}), false) AS _cert`] : []),
    ].join(', ')} FROM data
  ),
  leaf AS (
    SELECT ${[...keys, ...cluster].map((c) => `${c}, `).join('')}
      ${sums(
        (s) => `COALESCE(SUM(_w * _yv) FILTER (WHERE ${inSide(s)}), 0) AS _y${s},
      COALESCE(SUM(_w) FILTER (WHERE _in AND ${inSide(s)}), 0) AS _x${s}, COUNT(*) FILTER (WHERE _in AND ${inSide(s)}) AS _cases${s}`,
      )},
      ${pair ? 'COALESCE(BOOL_OR(_side IS NOT NULL), false)' : 'true'} AS _any
      ${certainty ? ', BOOL_OR(_cert) AS _cert, BOOL_AND(_w = 1) AS _unit_weight' : ''}
    FROM projected GROUP BY ALL
  ),
  totals AS (${grouped([])})${designCtes},
  pairs AS (
    ${pairs}
  )
SELECT ${by}, _ya, _xa, _casesa::BIGINT, _yb, _xb, _casesb::BIGINT, ${errors}, ${design ? '_missing_design' : 'false'}
FROM pairs ${design ? 'CROSS JOIN design' : ''}
ORDER BY ALL`;
}

/** The rows of `gapEstimatesSql(query)` as returned by DuckDB's `getRowsJson`. */
export function readGapEstimates(query: GapQuery, rows: unknown[][]): GapEstimate[] {
  const size = query.keys.length;
  const number = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map(([mask, ...values]) => {
    const figures = values.slice(size);
    return {
      keys: values.slice(0, size).map((v, i) => (Number(mask) & (1 << (size - i - 1)) ? null : String(v ?? ''))),
      a: { y: Number(figures[0]), x: Number(figures[1]), cases: Number(figures[2]), se: number(figures[6]) },
      b: { y: Number(figures[3]), x: Number(figures[4]), cases: Number(figures[5]), se: number(figures[7]) },
      seDifference: number(figures[8]),
      seLogRatio: number(figures[9]),
      missingDesign: figures[10] === true,
    };
  });
}
