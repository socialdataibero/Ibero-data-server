import 'reflect-metadata'; // @Type in the DTO reads emitted metadata; Nest loads this in the app.
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { ListAccountsDto } from './list-accounts.dto.js';

const ORG_A = '6f1c2a4e-0b7d-4c1e-9a7f-3d2b1c0e9f8a';
const ORG_B = '0e9f8a3d-2b1c-4c1e-9a7f-6f1c2a4e0b7d';

/** A query string as Express hands it over: one value is a string, a repeated one an array. */
async function check(query: Record<string, unknown>) {
  const dto = plainToInstance(ListAccountsDto, query);
  const errors = await validate(dto);
  return { dto, fields: errors.map((e) => e.property) };
}

describe('ListAccountsDto', () => {
  it('takes one or several roles and organizations', async () => {
    const one = await check({ role: 'ADMIN', organizationId: ORG_A });
    expect(one.fields).toEqual([]);
    expect(one.dto.role).toEqual(['ADMIN']);
    expect(one.dto.organizationId).toEqual([ORG_A]);

    const several = await check({ role: ['ADMIN', 'EDITOR'], organizationId: [ORG_A, ORG_B] });
    expect(several.fields).toEqual([]);
    expect(several.dto.role).toEqual(['ADMIN', 'EDITOR']);
    expect(several.dto.organizationId).toEqual([ORG_A, ORG_B]);
  });

  it('refuses an unknown role or an organization id that is not a UUID', async () => {
    expect((await check({ role: ['ADMIN', 'OWNER'] })).fields).toEqual(['role']);
    expect((await check({ organizationId: 'ibero' })).fields).toEqual(['organizationId']);
  });

  it('reads mustChangePassword from the words true and false only', async () => {
    expect((await check({ mustChangePassword: 'true' })).dto.mustChangePassword).toBe(true);
    expect((await check({ mustChangePassword: 'false' })).dto.mustChangePassword).toBe(false);
    expect((await check({ mustChangePassword: '1' })).fields).toEqual(['mustChangePassword']);
  });

  it('takes one of the known orders', async () => {
    expect((await check({ sort: 'organizations-desc' })).fields).toEqual([]);
    expect((await check({ sort: 'email' })).fields).toEqual(['sort']);
  });

  it('leaves every filter out when the query has none', async () => {
    const { dto, fields } = await check({});
    expect(fields).toEqual([]);
    expect(dto.role).toBeUndefined();
    expect(dto.organizationId).toBeUndefined();
    expect(dto.mustChangePassword).toBeUndefined();
  });
});
