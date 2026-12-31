/**
 * The last step of every template: from an estimate (value, standard error, records) to what is
 * shown next to it. It is the only place with these rules, so every template and the web agree.
 */

/** 90% confidence, the level official statistics use for sample figures. */
export const Z_90 = 1.645;
/** Coefficients of variation from which precision is moderate and low. */
export const CV_MODERATE = 0.15;
export const CV_LOW = 0.3;
/** With fewer records than this, precision is low whatever its coefficient of variation. */
export const MIN_RECORDS = 30;
/** A smaller standard error is 0 with rounding noise. */
const SE_TOLERANCE = 1e-12;

export type Precision =
  | 'alta'
  | 'moderada'
  | 'baja'
  // Not a precision, and never shown as 0:
  | 'no definida'
  | 'sin dato'
  | 'sin información'
  | 'sin error de muestreo'
  | 'diseño no declarado';

/** What the figure is: it decides the limits of the interval and the words of the reason. */
export type FigureKind = 'proportion' | 'mean' | 'ratio' | 'count';

/** Why a source has no standard errors at all, when it is not that nothing was sampled. */
export type NoDesign = 'undeclared' | 'incomplete';

export interface FinalStepInput {
  kind: FigureKind;
  num: number;
  /** Ignored in a count, whose value is `num`. */
  den: number;
  se: number | null;
  /** The records the figure rests on: those of `den`, or those of `num` in a count. */
  cases: number;
  noDesign: NoDesign | null;
  /** The source declares this place without enough sample, and a variable has no answers in it. */
  noInformation: boolean;
  /** A ratio whose numerator is part of its denominator: its interval does not go over 1. */
  bounded?: boolean;
}

export interface FinalStep {
  value: number | null;
  se: number | null;
  cv: number | null;
  li: number | null;
  ls: number | null;
  precision: Precision;
  /** Why the figure is empty or its precision is low or undefined; `''` when there is nothing to say. */
  motivo: string;
}

/** The step of a figure of low precision the user chose not to see: empty, and it still says why. */
export function omitLowPrecision(step: FinalStep): FinalStep {
  return step.precision === 'baja' ? { ...step, value: null, se: null, cv: null, li: null, ls: null } : step;
}

const WORDS: Record<FigureKind, { empty: string; few: string; zero: string; same: string }> = {
  proportion: {
    empty: 'sin registros en el denominador',
    few: 'en el denominador',
    zero: 'proporción igual a 0',
    same: 'la misma proporción',
  },
  mean: {
    empty: 'sin registros con dato de la medida',
    few: 'con dato de la medida',
    zero: 'promedio igual a 0',
    same: 'el mismo promedio',
  },
  ratio: {
    empty: 'sin registros en el denominador',
    few: 'en el denominador',
    zero: 'razón igual a 0',
    same: 'la misma razón',
  },
  count: { empty: '', few: 'en el conteo', zero: 'conteo igual a 0', same: 'el mismo conteo' },
};

const NO_DESIGN: Record<NoDesign, string> = {
  undeclared: 'la edición no tiene estrato ni UPM declarados: no se puede calcular el error',
  incomplete: 'hay registros sin estrato o UPM: no se puede calcular el error',
};

export function finalStep(input: FinalStepInput): FinalStep {
  const { kind, num, den, cases } = input;
  if (input.noInformation) {
    return {
      value: null, se: null, cv: null, li: null, ls: null,
      precision: 'sin información',
      motivo: 'municipio sin muestra suficiente',
    };
  }
  const value = kind === 'count' ? num : den === 0 ? null : num / den;
  const se = input.se !== null && input.se < SE_TOLERANCE ? 0 : input.se;
  const words = WORDS[kind];
  const measured = value !== null && se !== null;
  const cv = measured && value !== 0 ? se / Math.abs(value) : null;
  const li = measured ? value - Z_90 * se : null;
  const ls = measured ? value + Z_90 * se : null;

  // The order matters: a small group has low precision even when its error is 0.
  const [precision, motivo] = ((): [Precision, string] => {
    if (value === null) return ['sin dato', words.empty];
    if (se === null) {
      return input.noDesign ? ['diseño no declarado', NO_DESIGN[input.noDesign]] : ['sin error de muestreo', ''];
    }
    if (cases < MIN_RECORDS) return ['baja', `menos de ${MIN_RECORDS} registros ${words.few}`];
    if (value === 0) return ['no definida', `${words.zero}: el coeficiente de variación no está definido`];
    if (se === 0) return ['no definida', `error estándar igual a 0: todas las UPM del dominio tienen ${words.same}`];
    if (cv! >= CV_LOW) return ['baja', 'coeficiente de variación de 30% o más'];
    return [cv! >= CV_MODERATE ? 'moderada' : 'alta', ''];
  })();

  return {
    value,
    se,
    cv,
    // A share stays between 0 and 1, and a ratio and a count are not negative; a mean can be.
    li: li === null || kind === 'mean' ? li : Math.max(0, li),
    ls: ls === null || !(kind === 'proportion' || input.bounded) ? ls : Math.min(1, ls),
    precision,
    motivo,
  };
}

export interface DifferenceInput {
  /** The two figures as they are shown: `null` when one is empty. */
  a: number | null;
  b: number | null;
  se: number | null;
  /** Standard error of ln(a / b). */
  seLog: number | null;
  noDesign: NoDesign | null;
  noInformation: boolean;
  /** One of the two was left empty for its low precision; together with the other they would give it back. */
  omitted: boolean;
}

/** `''`: there is nothing to say of the difference. */
export type DifferenceState =
  | ''
  | 'omitida'
  | Extract<Precision, 'no definida' | 'sin dato' | 'sin información' | 'sin error de muestreo' | 'diseño no declarado'>;

export interface DifferenceStep {
  diferencia: number | null;
  ee_diferencia: number | null;
  li_diferencia: number | null;
  ls_diferencia: number | null;
  /** The 90% interval includes 0: one group cannot be said to be over the other. */
  cabe_en_margen: boolean | null;
  cociente: number | null;
  ee_log_cociente: number | null;
  li_cociente: number | null;
  ls_cociente: number | null;
  estado: DifferenceState;
  motivo: string;
}

/**
 * The last step of a difference between two figures and of their quotient. It has no level of
 * precision: the coefficient of variation of a difference close to 0 is huge with a small error.
 */
export function differenceStep(input: DifferenceInput): DifferenceStep {
  const { a, b } = input;
  const clean = (se: number | null) => (se !== null && se < SE_TOLERANCE ? 0 : se);
  const [se, seLog] = [clean(input.se), clean(input.seLog)];
  const empty = (estado: DifferenceState, motivo: string): DifferenceStep => ({
    diferencia: null, ee_diferencia: null, li_diferencia: null, ls_diferencia: null, cabe_en_margen: null,
    cociente: null, ee_log_cociente: null, li_cociente: null, ls_cociente: null, estado, motivo,
  });
  if (input.noInformation) return empty('sin información', 'municipio sin muestra suficiente');
  if (input.omitted) return empty('omitida', 'alguna de las dos cifras tiene precisión baja');
  if (a === null || b === null) return empty('sin dato', 'alguno de los dos grupos no tiene registros');

  const diferencia = a - b;
  const [li, ls] = se === null ? [null, null] : [diferencia - Z_90 * se, diferencia + Z_90 * se];
  const cociente = b === 0 ? null : a / b;
  // Its interval is symmetric in the scale of the logarithm.
  const measured = cociente !== null && a > 0 && b > 0 && seLog !== null;
  const limit = (sign: 1 | -1) => (measured ? Math.exp(Math.log(cociente) + sign * Z_90 * seLog) : null);
  const [estado, motivo] = ((): [DifferenceState, string] => {
    if (se === null) {
      return input.noDesign ? ['diseño no declarado', NO_DESIGN[input.noDesign]] : ['sin error de muestreo', ''];
    }
    return se === 0
      ? ['no definida', 'error estándar de la diferencia igual a 0: todas las UPM con registros de los dos grupos dan la misma diferencia']
      : ['', ''];
  })();
  return {
    diferencia,
    ee_diferencia: se,
    li_diferencia: li,
    ls_diferencia: ls,
    cabe_en_margen: se ? li! <= 0 && ls! >= 0 : null,
    cociente,
    ee_log_cociente: measured ? seLog : null,
    li_cociente: limit(-1),
    ls_cociente: limit(1),
    estado,
    motivo,
  };
}
