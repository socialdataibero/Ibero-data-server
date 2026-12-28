import { stratumVarianceSql, type RatioQuery } from '../analysis/standard-error.js';
import { combinations, MAX_BREAKDOWN_CATEGORIES, MAX_CELLS } from './breakdowns.js';

interface DistributionQuery extends Pick<RatioQuery, 'weight' | 'stratum' | 'psu' | 'certainty'> {
  /** Group (if any), followed by the breakdowns, in result order. */
  keys: string[];
  breakdownCount: number;
  /** The category as text, or NULL for a row outside the denominator. */
  category: string;
  missing: string;
}

/**
 * Read the file once and sum weights at the finest grain before building the marginal domains.
 * The global category list is crossed with the aggregated domains, preserving zero-count
 * categories in every domain. A rolled-up key is distinguished from an empty key by _mask.
 */
export function distributionEstimatesSql(query: DistributionQuery): string {
  const keys = query.keys.map((_, i) => `_k${i}`);
  const domain = ['_mask', ...keys];
  const domainBy = domain.join(', ');
  const national = 2 ** keys.length - 1;
  const design = query.stratum !== null && query.psu !== null;
  const certainty = design && query.certainty;
  const cluster = design ? ['_h', '_u'] : [];
  const binKeys = ['_cat', ...cluster];
  const weight = query.weight ? `CAST(${query.weight} AS DOUBLE)` : '1.0';
  const groupings = combinations(keys).map((split) => `(${[...split, ...binKeys].join(', ')})`);
  const breakdowns = keys.slice(keys.length - query.breakdownCount);
  const counts = breakdowns.map((key) => `COUNT(DISTINCT NULLIF(${key}, '')) FILTER (WHERE _mask = 0) AS ${key}_levels`);
  const allowed = query.breakdownCount
    ? ['_cells <= ' + MAX_CELLS, ...breakdowns.map((key) => `${key}_levels <= ${MAX_BREAKDOWN_CATEGORIES}`)].join(' AND ')
    : 'true';
  const designCtes = design ? `,
  strata AS (
    SELECT _h, COUNT(DISTINCT _u)::DOUBLE AS _nh,
      ${certainty ? 'BOOL_OR(_cert) OR BOOL_AND(_unit_weight)' : 'false'} AS _certain
    FROM bins WHERE _mask = ${national} GROUP BY _h
  ),
  psus AS (
    SELECT ${domainBy}, _h, _u, SUM(_weight) AS _x
    FROM bins SEMI JOIN checked USING (${domainBy})
    GROUP BY ${domainBy}, _h, _u
  ),
  stratum_x AS (
    SELECT ${domainBy}, _h, _nh, _certain, SUM(_x) AS _sx, SUM(_x * _x) AS _sxx
    FROM psus JOIN strata USING (_h) GROUP BY ALL
  ),
  domain_x AS (
    SELECT ${domainBy},
      SUM(_sx) FILTER (WHERE NOT _certain) AS _sampled_x,
      SUM(${stratumVarianceSql('_sxx', '_sx')}) AS _vxx
    FROM stratum_x GROUP BY ${domainBy}
  ),
  stratum_y AS (
    SELECT ${domain.map((key) => `b.${key}`).join(', ')}, b._h, b._cat,
      SUM(b._weight) AS _sy, SUM(b._weight * b._weight) AS _syy, SUM(b._weight * p._x) AS _syx
    FROM bins b JOIN psus p USING (${domainBy}, _h, _u)
    WHERE b._cat IS NOT NULL GROUP BY ALL
  ),
  domain_y AS (
    SELECT ${domainBy}, _cat,
      SUM(${stratumVarianceSql('_syy', '_sy')}) AS _vyy,
      SUM(${stratumVarianceSql('_syx', '_sy', '_sx')}) AS _vyx
    FROM stratum_y JOIN stratum_x USING (${domainBy}, _h)
    GROUP BY ${domainBy}, _cat
  )` : '';
  const noError = `_missing_design${certainty ? ' OR COALESCE(_sampled_x, 0) = 0' : ''}`;
  // For z = (Y_u - R * X_u) / X, Var(z) = (Var(Y_u) - 2R Cov(Y_u, X_u) + R² Var(X_u)) / X².
  // A PSU with no category contributes zero Y, but its X and its place in n_h still count.
  const se = design
    ? `CASE WHEN _x <= 0 OR ${noError} THEN NULL
        ELSE SQRT(GREATEST(COALESCE(_vyy, 0) - 2 * _ratio * COALESCE(_vyx, 0) + _ratio * _ratio * _vxx, 0)) / _x END`
    : 'NULL::DOUBLE';
  // The error of the category's total: the variance of Y alone.
  const seY = design
    ? `CASE WHEN ${noError} THEN NULL ELSE SQRT(GREATEST(COALESCE(_vyy, 0), 0)) END`
    : 'NULL::DOUBLE';

  return `WITH projected AS (
    SELECT ${[
      ...query.keys.map((expr, i) => `COALESCE(CAST(${expr} AS VARCHAR), '') AS ${keys[i]}`),
      `${query.category} AS _cat`,
      `${weight} AS _w`,
      `(${query.missing}) AS _missing`,
      ...(design ? [`CAST(${query.stratum} AS VARCHAR) AS _h`, `CAST(${query.psu} AS VARCHAR) AS _u`] : []),
      ...(certainty ? [`COALESCE((${certainty}), false) AS _cert`] : []),
    ].join(', ')} FROM data
  ),
  leaf AS (
    SELECT ${[...keys, ...binKeys].join(', ')},
      COALESCE(SUM(_w) FILTER (WHERE _cat IS NOT NULL), 0) AS _weight,
      COUNT(*) FILTER (WHERE _cat IS NOT NULL) AS _cases, COUNT(*) FILTER (WHERE _missing) AS _missing
      ${certainty ? ', BOOL_OR(_cert) AS _cert, BOOL_AND(_w = 1) AS _unit_weight' : ''}
    FROM projected GROUP BY ALL
  ),
  bins AS (
    SELECT ${keys.length ? `GROUPING_ID(${keys.join(', ')})` : '0'} AS _mask,
      ${[...keys.map((k) => `COALESCE(${k}, '') AS ${k}`), ...binKeys].join(', ')},
      SUM(_weight) AS _weight, SUM(_cases) AS _cases, SUM(_missing) AS _missing
      ${certainty ? ', BOOL_OR(_cert) AS _cert, BOOL_AND(_unit_weight) AS _unit_weight' : ''}
    FROM leaf GROUP BY GROUPING SETS (${groupings.join(', ')})
  ),
  category_totals AS (
    SELECT ${domainBy}, _cat, SUM(_weight) AS _y, SUM(_cases) AS _cases, SUM(_missing) AS _missing
    FROM bins GROUP BY ${domainBy}, _cat
  ),
  domains AS (
    SELECT ${domainBy}, SUM(_y) AS _x, SUM(_cases) AS _cases, SUM(_missing) AS _missing
    FROM category_totals GROUP BY ${domainBy}
  ),
  categories AS (
    SELECT _cat FROM category_totals WHERE _mask = ${national} AND _cat IS NOT NULL
  ),
  footprint AS (
    SELECT COUNT(*) * (SELECT COUNT(*) FROM categories) AS _cells,
      COALESCE(SUM(_missing) FILTER (WHERE _mask = ${national}), 0) AS _missing
      ${counts.length ? ', ' + counts.join(', ') : ''}
    FROM domains
  ),
  summary AS (
    SELECT *, ${design ? `EXISTS(SELECT 1 FROM bins WHERE _mask = ${national} AND (_h IS NULL OR _u IS NULL))` : 'false'} AS _missing_design
    FROM footprint
  ),
  checked AS (
    SELECT domains.* FROM domains CROSS JOIN summary WHERE _cells > 0 AND ${allowed}
  )${designCtes},
  cells AS (
    SELECT ${domain.map((key) => `d.${key}`).join(', ')}, c._cat, d._x, d._cases,
      COALESCE(t._y, 0) AS _y, COALESCE(t._cases, 0) AS _cases_y, COALESCE(t._y, 0) / d._x AS _ratio
    FROM checked d CROSS JOIN categories c
    LEFT JOIN category_totals t USING (${domainBy}, _cat)
  ),
  estimates AS (
    SELECT ${domainBy}, _cat, _y, _x, _cases, ${se} AS _se, _cases_y, ${seY} AS _se_y
    FROM cells CROSS JOIN summary
    ${design ? `LEFT JOIN domain_x USING (${domainBy}) LEFT JOIN domain_y USING (${domainBy}, _cat)` : ''}
  )
SELECT summary.*, e.*
FROM summary LEFT JOIN estimates e ON true
ORDER BY ${domainBy}, _cat`;
}
