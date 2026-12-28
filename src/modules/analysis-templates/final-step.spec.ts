import { describe, expect, it } from 'vitest';
import { finalStep, type FinalStepInput } from './final-step.js';

const step = (over: Partial<FinalStepInput>) =>
  finalStep({ kind: 'proportion', num: 50, den: 100, se: 0.05, cases: 100, noDesign: null, noInformation: false, ...over });

describe('finalStep', () => {
  it('gives the figure, its coefficient of variation and its 90% interval', () => {
    const { value, cv, li, ls, precision, motivo } = step({});
    expect([value, cv, precision, motivo]).toEqual([0.5, 0.1, 'alta', '']);
    expect([li, ls]).toEqual([expect.closeTo(0.41775, 10), expect.closeTo(0.58225, 10)]);
  });

  it.each([
    [0.0749, 'alta'], [0.075, 'moderada'], [0.1499, 'moderada'], [0.15, 'baja'],
  ])('the thresholds are «less than»: an error of %s over 0.5 is %s', (se, precision) => {
    expect(step({ se }).precision).toBe(precision);
  });

  it('fewer than 30 records are low precision, before looking at the error', () => {
    expect(step({ cases: 30 }).precision).toBe('alta');
    expect(step({ cases: 29 })).toMatchObject({ precision: 'baja', motivo: 'menos de 30 registros en el denominador' });
    expect(step({ cases: 29, se: 0 }).precision).toBe('baja');
    expect(step({ kind: 'count', cases: 29 }).motivo).toBe('menos de 30 registros en el conteo');
  });

  it('the states that are not a precision', () => {
    expect(step({ num: 0, den: 0, se: null, cases: 0 })).toMatchObject({ value: null, precision: 'sin dato', li: null });
    expect(step({ se: null })).toMatchObject({ value: 0.5, precision: 'sin error de muestreo', motivo: '', li: null });
    expect(step({ se: null, noDesign: 'undeclared' }).precision).toBe('diseño no declarado');
    expect(step({ num: 0, se: 0 })).toMatchObject({ value: 0, cv: null, precision: 'no definida' });
    // Rounding noise is not an error.
    expect(step({ se: 1e-14 })).toMatchObject({ se: 0, precision: 'no definida' });
    expect(step({ num: 0, noInformation: true })).toMatchObject({
      value: null, se: null, precision: 'sin información', motivo: 'municipio sin muestra suficiente',
    });
  });

  it('keeps the interval inside what the figure can be', () => {
    expect(step({ num: 2, se: 0.1 }).li).toBe(0);
    expect(step({ num: 98, se: 0.1 }).ls).toBe(1);
    expect(step({ kind: 'count', num: 5, se: 10 })).toMatchObject({ value: 5, li: 0, ls: 21.45 });
    expect(step({ kind: 'mean', num: -50, se: 0.05 })).toMatchObject({ value: -0.5, cv: 0.1, precision: 'alta' });
  });
});
