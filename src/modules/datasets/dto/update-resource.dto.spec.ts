import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { UpdateResourceDto } from './update-resource.dto.js';

async function check(body: object) {
  const dto = plainToInstance(UpdateResourceDto, body);
  const errors = await validate(dto);
  return { title: dto.title, messages: errors.flatMap((e) => Object.values(e.constraints ?? {})) };
}

describe('UpdateResourceDto', () => {
  it('takes a trimmed title, or null to take it away', async () => {
    expect(await check({ title: ' Censo sin EDAD ' })).toEqual({ title: 'Censo sin EDAD', messages: [] });
    expect(await check({ title: null })).toEqual({ title: null, messages: [] });
  });

  it('needs title: an empty body must not erase the one it has', async () => {
    expect((await check({})).messages).toContain('title must be a string.');
    expect((await check({ title: 5 })).messages).toContain('title must be a string.');
    expect((await check({ title: 'a'.repeat(201) })).messages).toEqual(['title must be at most 200 characters long.']);
  });
});
