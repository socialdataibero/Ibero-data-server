import { DuckDBInstance } from '@duckdb/node-api';
import { ValidationPipe } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { isConditionInput, type ConditionInput } from './conditions.js';
import { PreviewTemplateDto } from './dto/preview-template.dto.js';
import type { VariableMetadata, VariableMetadataColumn } from './template-metadata.js';
import { runTemplate, type TemplateRequest } from './template-run.js';

const age: VariableMetadataColumn = { name: 'AGE', label: 'Edad', role: 'measure', unit: 'años' };
const columns: VariableMetadataColumn[] = [
  age,
  {
    name: 'YES', label: 'Lengua', role: 'dichotomous', positiveValue: '1', positiveLabel: 'Habla',
    categories: [{ code: '1', label: 'Habla' }, { code: '3', label: 'No habla' }],
  },
  {
    name: 'LEVEL', label: 'Escolaridad', role: 'ordinal', missingCodes: ['9'],
    categories: [
      { code: '1', label: 'Básica' }, { code: '2', label: 'Licenciatura' },
      { code: '3', label: 'Posgrado' }, { code: '9', label: 'No especificado' },
    ],
  },
];
const metadataWith = (changes: Partial<VariableMetadataColumn> = {}): VariableMetadata => ({
  title: 'T', source: 'T', edition: 2020, design: 'census', unit: 'person', unitPlural: 'personas',
  total: { level: 'país', code: '00', label: 'Todo el país' },
  columns: [{ ...age, ...changes }, ...columns.slice(1)],
  notInEdition: [], fileColumns: ['AGE', 'YES', 'LEVEL'],
  concepts: {},
  editionInfo: { id: 'e', name: null, year: 2020 }, editions: [], certainty: null, rowFilter: null,
});

const DATA = `SELECT * FROM (VALUES
  (0, '1', '1'), (14, '1', '2'), (15, '3', '3'), (64, '3', '9'), (65, '1', '2'), (999, '1', NULL), (NULL, '3', '1')
) AS t(AGE, YES, LEVEL)`;

async function run(conditions: ConditionInput[], options: Partial<TemplateRequest> = {}, metadata = metadataWith()) {
  const instance = await DuckDBInstance.create(':memory:');
  const connection = await instance.connect();
  try {
    await connection.run(`CREATE VIEW data AS ${DATA}`);
    return await runTemplate({ templateId: 'proportion', conditions, ...options }, metadata, async (queries) => {
      const answers: unknown[][][] = [];
      for (const sql of queries) answers.push((await connection.runAndReadAll(sql)).getRowsJson() as unknown[][]);
      return answers;
    });
  } finally {
    connection.closeSync();
    instance.closeSync();
  }
}

describe('conditions with ranges', () => {
  it('includes both ends, joins the ranges with OR and leaves the empty age out', async () => {
    const { rows, texts } = await run([{ variable: 'AGE', rangos: [[65, null], [0, 14]] }], {}, metadataWith({ missingCodes: ['999'] }));
    expect(rows[0]).toMatchObject({
      num: 3, den: 5, den_total: 7,
      corte_codigo: 'AGE[0,14][65,]',
      criterio: 'Edad: de 0 a 14 años o de 65 años y más, toda la población',
    });
    expect(texts.missing).toContain('2 registros con «No especificado» en edad');
  });

  it('a "not specified" code never meets a range that contains it, and counts when included', async () => {
    const { rows } = await run(
      [{ variable: 'AGE', rangos: [[60, null]] }], { missing: 'include' }, metadataWith({ missingCodes: ['999'] }),
    );
    expect(rows[0]).toMatchObject({ num: 2, den: 7 });
  });

  it('an empty cell of a measure not asked to everyone stays outside the universe', async () => {
    const { rows } = await run(
      [{ variable: 'AGE', rangos: [[null, 14]] }], { missing: 'include' }, metadataWith({ universe: 'población ocupada' }),
    );
    expect(rows[0]).toMatchObject({ num: 2, den: 6, den_total: 7 });
  });

  it('two ranges of one variable are two conditions, and its missing answers count once', async () => {
    const { rows, texts, warnings } = await run([
      { variable: 'AGE', rangos: [[0, 14]], etiqueta: 'Dependientes' },
      { variable: 'AGE', rangos: [[65, 120]], etiqueta: 'Dependientes' },
    ]);
    expect(rows.map((r) => [r.corte_codigo, r.num])).toEqual([['AGE[0,14]', 2], ['AGE[65,120]', 1]]);
    expect(new Set(rows.map((r) => r.criterio)).size).toBe(2);
    expect(texts.missing).toContain('1 registros con «No especificado» en edad.');
    expect(warnings.map((w) => w.code)).not.toContain('different_universes');
  });
});

it('a measure asked to everyone and measured from 15: an empty cell is "not specified" inside the rule', async () => {
  const rules = { universe: 'población de 15 años y más', questionUniverse: 'toda la población', indicatorRule: { column: 'LEVEL', min: 2 } };
  const condition = { variable: 'AGE', rangos: [[60, null]] as [number, null][] };
  // LEVEL >= 2: the ages 14, 15, 64 and 65, all of them known; the empty age has LEVEL 1.
  expect((await run([condition], { missing: 'include' }, metadataWith(rules))).rows[0]).toMatchObject({ num: 2, den: 4, den_total: 7 });
});

describe('conditions with values', () => {
  it('joins the values with OR and keeps the rules of "not specified"', async () => {
    const level = { variable: 'LEVEL', valores: ['3', '2'] };
    expect((await run([level])).rows[0]).toMatchObject({
      num: 3, den: 5, corte_codigo: 'LEVEL=["2","3"]', criterio: 'Escolaridad: Licenciatura o Posgrado, toda la población',
    });
    expect((await run([level], { missing: 'include' })).rows[0]).toMatchObject({ num: 3, den: 6 });
  });

  it('the positive value of a yes/no variable is the same condition as its name', async () => {
    const byName = await run(['YES']);
    const byValue = await run([{ variable: 'YES', valores: ['1'] }]);
    expect(byValue.rows).toEqual(byName.rows);
    expect(byValue.inputs.conditions).toEqual([{ variable: 'YES', valores: ['1'] }]);
    expect((await run(['YES', { variable: 'YES', valores: ['1'] }])).rows).toHaveLength(1);
  });
});

it.each<[ConditionInput, string]>([
  ['LEVEL', 'template_input_role_mismatch'],
  ['AGE', 'template_input_role_mismatch'],
  [{ variable: 'NOPE', valores: ['1'] }, 'template_input_unknown'],
  [{ variable: 'LEVEL', rangos: [[1, 2]] }, 'template_condition_kind'],
  [{ variable: 'AGE', valores: ['15'] }, 'template_condition_kind'],
  [{ variable: 'LEVEL', valores: ['7'] }, 'template_condition_value_unknown'],
  [{ variable: 'LEVEL', valores: ['2', '9'] }, 'template_condition_value_unknown'],
])('rejects %j with %s', async (condition, code) => {
  await expect(run([condition])).rejects.toMatchObject({ response: { code } });
});

it('a variable of a condition cannot also be the group', async () => {
  await expect(run([{ variable: 'LEVEL', valores: ['2'] }], { group: 'LEVEL' })).rejects.toMatchObject({
    response: { code: 'template_variable_in_two_roles' },
  });
});

describe('how a condition is written', () => {
  it.each([
    [{ variable: 'AGE' }],
    [{ variable: 'AGE', valores: ['1'], rangos: [[0, 1]] }],
    [{ variable: 'AGE', valores: [] }],
    [{ variable: 'AGE', valores: [1] }],
    [{ variable: 'AGE', rangos: [[14, 0]] }],
    [{ variable: 'AGE', rangos: [[0.5, 1]] }],
    [{ variable: 'AGE', rangos: [[null, null]] }],
    [{ variable: 'AGE', rangos: [['0', '1']] }],
    [{ variable: 'AGE', rangos: [[0, 1]], otro: true }],
    [null],
    [3],
  ])('does not take %j', (value) => {
    expect(isConditionInput(value)).toBe(false);
  });

  it('reaches the service unchanged through the global pipe', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const body = (conditions: unknown) => ({ resourceId: '5f0c3b1e-3c1a-4a53-9b0a-6f1d5c0c8a11', templateId: 'proportion', conditions });
    const send = (conditions: unknown) => pipe.transform(body(conditions), { type: 'body', metatype: PreviewTemplateDto });
    const conditions = ['YES', { variable: 'AGE', rangos: [[0, 14], [65, null]], etiqueta: 'Dependientes' }];
    expect((await send(conditions)).conditions).toEqual(conditions);
    await expect(send([{ variable: 'AGE', rangos: [[14, 0]] }])).rejects.toMatchObject({ status: 400 });
  });
});
