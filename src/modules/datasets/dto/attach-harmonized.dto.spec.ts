import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { AttachHarmonizedDto } from './attach-harmonized.dto.js';

async function check(title: unknown) {
  const dto = plainToInstance(AttachHarmonizedDto, { surveyId: 's1', title });
  const errors = await validate(dto);
  return { title: dto.title, messages: errors.flatMap((e) => Object.values(e.constraints ?? {})) };
}

describe('AttachHarmonizedDto title', () => {
  it('is optional and trimmed', async () => {
    expect(await check(undefined)).toEqual({ title: undefined, messages: [] });
    expect(await check('  Censo sin EDAD ')).toEqual({ title: 'Censo sin EDAD', messages: [] });
    expect(await check('   ')).toEqual({ title: '', messages: [] });
  });

  it('is text of at most 200 characters', async () => {
    expect((await check('a'.repeat(200))).messages).toEqual([]);
    expect((await check('a'.repeat(201))).messages).toEqual(['title must be at most 200 characters long.']);
    expect((await check(5)).messages).toContain('title must be a string.');
  });
});
