import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthService } from '../auth/auth.service.js';
import { UsersService } from './users.service.js';

async function makeService(password: string) {
  const user = {
    id: 'u1',
    email: 'u1@example.test',
    fullName: 'User One',
    isSysadmin: false,
    isActive: true,
    tokenVersion: 0,
    passwordHash: await bcrypt.hash(password, 4),
    mustChangePassword: true,
  };
  const prisma = {
    user: {
      findUnique: vi.fn(async () => user),
      findMany: vi.fn(async ({ where }: any) =>
        where.email.equals.toLowerCase() === user.email ? [{ id: user.id, email: user.email }] : []),
      update: vi.fn(async ({ data }: any) => {
        const { tokenVersion, ...rest } = data;
        Object.assign(user, rest);
        if (tokenVersion?.increment) user.tokenVersion += tokenVersion.increment;
        return user;
      }),
    },
  };
  const jwt = new JwtService({ secret: 'test-secret' });
  const auth = new AuthService(prisma as any, jwt);
  return { service: new UsersService(prisma as any, auth), auth, jwt, prisma, user };
}

describe('UsersService.changePassword', () => {
  it('stores a new hash when the current password matches', async () => {
    const { service, user } = await makeService('old-password');
    await service.changePassword('u1', 'old-password', 'new-password');
    expect(await bcrypt.compare('new-password', user.passwordHash)).toBe(true);
  });

  it('rejects a wrong current password and keeps the old hash', async () => {
    const { service, prisma, user } = await makeService('old-password');
    await expect(service.changePassword('u1', 'nope', 'new-password')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(await bcrypt.compare('old-password', user.passwordHash)).toBe(true);
  });

  it('refuses keeping the same password and, with a new one, lifts the temporary password', async () => {
    const { service, user } = await makeService('Temporal2026');
    await expect(service.changePassword('u1', 'Temporal2026', 'Temporal2026')).rejects.toMatchObject({
      response: { code: 'same_password' },
    });
    expect(user.mustChangePassword).toBe(true);
    await service.changePassword('u1', 'Temporal2026', 'Propia-2026x');
    expect(user.mustChangePassword).toBe(false);
  });

  it('signs out sessions opened before the change and keeps the current one (SDI-133)', async () => {
    const { service, auth, jwt } = await makeService('old-password');
    const before = jwt.verify((await auth.login({ email: 'u1@example.test', password: 'old-password' })).accessToken);
    const legacy = { sub: 'u1', email: 'u1@example.test', isSysadmin: false };
    expect(await auth.validateUser(legacy)).not.toBeNull();

    const { accessToken } = await service.changePassword('u1', 'old-password', 'new-password');

    expect(await auth.validateUser(before)).toBeNull();
    expect(await auth.validateUser(legacy)).toBeNull();
    expect(await auth.validateUser(jwt.verify(accessToken))).not.toBeNull();
  });
});

describe('UsersService.listAccounts', () => {
  function makeListService() {
    const prisma = {
      user: {
        count: vi.fn(async (_args: unknown) => 0),
        findMany: vi.fn(async (_args: unknown) => []),
      },
    };
    const service = new UsersService(prisma as any, {} as AuthService);
    const whereOf = async (query: Parameters<UsersService['listAccounts']>[0]) => {
      await service.listAccounts(query);
      const { where } = prisma.user.findMany.mock.calls.at(-1)![0] as any;
      expect(prisma.user.count).toHaveBeenLastCalledWith({ where });
      return where;
    };
    const orderOf = async (query: Parameters<UsersService['listAccounts']>[0]) => {
      await service.listAccounts(query);
      return (prisma.user.findMany.mock.calls.at(-1)![0] as any).orderBy;
    };
    return { whereOf, orderOf };
  }

  it('sorts by name unless told otherwise, always ending on the unique email', async () => {
    const { orderOf } = makeListService();
    expect(await orderOf({})).toEqual([{ fullName: 'asc' }, { email: 'asc' }]);
    expect(await orderOf({ sort: 'name-desc' })).toEqual([{ fullName: 'desc' }, { email: 'desc' }]);
    expect(await orderOf({ sort: 'recent' })).toEqual([{ createdAt: 'desc' }, { email: 'asc' }]);
    expect(await orderOf({ sort: 'organizations-desc' })).toEqual([
      { memberships: { _count: 'desc' } },
      { fullName: 'asc' },
      { email: 'asc' },
    ]);
  });

  it('filters by role and organization on one membership', async () => {
    const { whereOf } = makeListService();
    expect(await whereOf({ role: ['ADMIN', 'EDITOR'], organizationId: ['org-a'] })).toEqual({
      memberships: { some: { role: { in: ['ADMIN', 'EDITOR'] }, organizationId: { in: ['org-a'] } } },
    });
    expect(await whereOf({ organizationId: ['org-a', 'org-b'] })).toEqual({
      memberships: { some: { organizationId: { in: ['org-a', 'org-b'] } } },
    });
  });

  it('filters by temporary password, both ways', async () => {
    const { whereOf } = makeListService();
    expect(await whereOf({ mustChangePassword: true })).toEqual({ mustChangePassword: true });
    expect(await whereOf({ mustChangePassword: false })).toEqual({ mustChangePassword: false });
  });

  it('combines the filters with the search and the status', async () => {
    const { whereOf } = makeListService();
    expect(await whereOf({ q: 'ana', status: 'inactive', role: ['MEMBER'], mustChangePassword: true })).toEqual({
      OR: [
        { fullName: { contains: 'ana', mode: 'insensitive' } },
        { email: { contains: 'ana', mode: 'insensitive' } },
      ],
      isActive: false,
      mustChangePassword: true,
      memberships: { some: { role: { in: ['MEMBER'] } } },
    });
  });

  it('adds no condition for empty filters', async () => {
    const { whereOf } = makeListService();
    expect(await whereOf({ role: [], organizationId: [] })).toEqual({});
  });
});
