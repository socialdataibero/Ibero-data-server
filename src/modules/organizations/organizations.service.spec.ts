import { NotFoundException } from '@nestjs/common';
import { OrganizationsService } from './organizations.service.js';

function makeDeps() {
  const orgs = new Map<string, any>();
  const analyses = new Map<string, any>();
  const datasetOrgById = new Map<string, string>();

  const prisma = {
    organization: {
      findUnique: vi.fn(async ({ where }: any) => {
        const o = orgs.get(where.id);
        return o ? { ...o, members: [] } : null;
      }),
      delete: vi.fn(async ({ where }: any) => {
        const o = orgs.get(where.id);
        orgs.delete(where.id);
        return o;
      }),
    },
    dataset: {
      findMany: vi.fn(async ({ where }: any) => {
        const orgId = where.organizationId;
        return [...datasetOrgById.entries()].filter(([, o]) => o === orgId).map(([id]) => ({ id }));
      }),
    },
    analysis: {
      findMany: vi.fn(async ({ where }: any) => {
        const orgId = where.dataset.organizationId;
        return [...analyses.values()].filter((a) => datasetOrgById.get(a.datasetId) === orgId);
      }),
    },
  };

  const storage = { remove: vi.fn(async () => undefined), removeDir: vi.fn(async () => undefined) };

  return {
    prisma,
    storage,
    orgs,
    addOrg: (o: any) => orgs.set(o.id, o),
    addDatasetToOrg: (datasetId: string, organizationId: string) => datasetOrgById.set(datasetId, organizationId),
    addAnalysis: (a: any) => analyses.set(a.id, a),
  };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new OrganizationsService(deps.prisma as any, deps.storage as any);
}

describe('OrganizationsService.remove', () => {
  it('borra la organización, la carpeta de CADA uno de sus datasets, y los archivos de sus análisis', async () => {
    const deps = makeDeps();
    deps.addOrg({ id: 'org-1', name: 'Ibero' });
    deps.addDatasetToOrg('d1', 'org-1');
    deps.addDatasetToOrg('d2', 'org-1');
    deps.addAnalysis({ id: 'an1', datasetId: 'd1', resultStorageKey: 'analyses/an1.parquet' });

    const service = makeService(deps);
    await service.remove('org-1');

    expect(deps.orgs.has('org-1')).toBe(false);
    expect(deps.storage.removeDir).toHaveBeenCalledWith('d1');
    expect(deps.storage.removeDir).toHaveBeenCalledWith('d2');
    expect(deps.storage.remove).toHaveBeenCalledWith('analyses/an1.parquet');
  });

  it('no toca la carpeta de un dataset de OTRA organización', async () => {
    const deps = makeDeps();
    deps.addOrg({ id: 'org-1', name: 'Ibero' });
    deps.addOrg({ id: 'org-2', name: 'Otra' });
    deps.addDatasetToOrg('d1', 'org-1');
    deps.addDatasetToOrg('d-ajeno', 'org-2');

    const service = makeService(deps);
    await service.remove('org-1');

    expect(deps.storage.removeDir).not.toHaveBeenCalledWith('d-ajeno');
  });

  it('rechaza borrar una organización que no existe', async () => {
    const deps = makeDeps();
    const service = makeService(deps);
    await expect(service.remove('no-existe')).rejects.toBeInstanceOf(NotFoundException);
    expect(deps.prisma.organization.delete).not.toHaveBeenCalled();
  });
});

describe('OrganizationsService membership protections', () => {
  function setup(roles: Record<string, string>, inactive: string[] = []) {
    const members = Object.entries(roles).map(([userId, role]) => ({
      userId,
      role,
      user: { id: userId, email: `${userId}@example.com`, fullName: userId, isActive: !inactive.includes(userId), memberships: [{ id: userId }] },
    }));
    const tx = {
      $queryRaw: vi.fn(async () => []),
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
          members.find((member) => member.userId === where.id)?.user ?? null),
      },
      organizationMember: {
        findUnique: vi.fn(async ({ where }: any) => members.find((m) => m.userId === where.userId_organizationId.userId)),
        count: vi.fn(async ({ where }: any) =>
          members.filter((m) => m.role === where.role && (!where.user?.isActive || m.user.isActive)).length),
        upsert: vi.fn(async () => ({})), delete: vi.fn(async () => ({})),
      },
    };
    const prisma = { organization: { findUnique: vi.fn(async () => ({ id: 'org', _count: { datasets: 0, members: members.length }, members })) }, $transaction: (fn: any) => fn(tx) };
    return { service: new OrganizationsService(prisma as any, {} as any), tx };
  }
  it('blocks removing or demoting the last admin', async () => {
    const { service, tx } = setup({ admin: 'ADMIN', member: 'MEMBER' });
    await expect(service.removeMember('org', 'admin')).rejects.toMatchObject({ status: 409, response: { code: 'last_admin' } });
    await expect(service.addMember('org', { userId: 'admin', role: 'MEMBER' })).rejects.toMatchObject({ status: 409, response: { code: 'last_admin' } });
    expect(tx.organizationMember.delete).not.toHaveBeenCalled();
    expect(tx.organizationMember.upsert).not.toHaveBeenCalled();
  });
  it('allows changes when another admin remains and removing non-admins', async () => {
    const { service } = setup({ a: 'ADMIN', b: 'ADMIN', c: 'MEMBER' });
    await expect(service.removeMember('org', 'a')).resolves.toBeDefined();
    await expect(service.addMember('org', { userId: 'a', role: 'MEMBER' })).resolves.toBeDefined();
    await expect(service.removeMember('org', 'c')).resolves.toBeDefined();
  });
  it('counts only active admins', async () => {
    // `b` is deactivated: `a` is the only admin who can manage the organization.
    const { service } = setup({ a: 'ADMIN', b: 'ADMIN' }, ['b']);
    await expect(service.removeMember('org', 'a')).rejects.toMatchObject({ status: 409, response: { code: 'last_admin' } });
    await expect(service.removeMember('org', 'b')).resolves.toBeDefined();
  });
  it('returns 404 when the user to add does not exist', async () => {
    const { service, tx } = setup({ admin: 'ADMIN' });
    await expect(service.addMember('org', { userId: 'missing', role: 'MEMBER' }))
      .rejects.toMatchObject({ status: 404, response: { code: 'user_not_found' } });
    expect(tx.organizationMember.upsert).not.toHaveBeenCalled();
  });
  it('creates the first admin account in the same transaction as the organization', async () => {
    // If creating the organization fails, rolling back the transaction must also take the account away.
    const tx = {
      organization: { findUnique: vi.fn(async () => null), create: vi.fn(async () => Promise.reject(new Error('db down'))) },
      user: { findMany: vi.fn(async () => []), create: vi.fn(async () => ({ id: 'new' })) },
    };
    const prisma = { user: { findMany: vi.fn(async () => []) }, $transaction: (fn: any) => fn(tx) };
    const service = new OrganizationsService(prisma as any, {} as any);
    const firstAdmin = { email: 'ana@example.com', fullName: 'Ana', password: 'Longphrase123' };
    await expect(service.create({ name: 'Ibero', slug: 'ibero', firstAdmin })).rejects.toThrow('db down');
    expect(tx.user.create).toHaveBeenCalledTimes(1);
    expect(tx.organization.create.mock.calls[0]).toMatchObject([
      { data: { members: { create: { userId: 'new', role: 'ADMIN' } } } },
    ]);
  });

  it('does not take a similar email for the same person when adding by email', async () => {
    // The database matches with ILIKE, where the `_` of ana_p@… also finds anaXp@….
    const findMany = vi.fn(async () => [{ id: 'other', email: 'anaXp@example.com' }]);
    const tx = {
      $queryRaw: vi.fn(async () => []),
      user: { findMany, create: vi.fn(async () => ({ id: 'new' })) },
      organizationMember: { findUnique: vi.fn(), create: vi.fn(async ({ data }: any) => data) },
    };
    const service = new OrganizationsService({ user: { findMany }, $transaction: (fn: any) => fn(tx) } as any, {} as any);
    const person = { email: 'ana_p@example.com', role: 'MEMBER' as const };
    await expect(service.addMemberByEmail('org', person)).rejects.toMatchObject({
      status: 400,
      response: { code: 'new_account_details_required' },
    });
    const added = await service.addMemberByEmail('org', { ...person, fullName: 'Ana', password: 'Longphrase123' });
    expect(added).toMatchObject({ userId: 'new', accountCreated: true });
    expect(tx.organizationMember.findUnique).not.toHaveBeenCalled();
  });
  it('shows who the members are only to members and sysadmins', async () => {
    const { service } = setup({ a: 'ADMIN' });
    const viewer = { id: 'outsider', email: 'x@example.com', fullName: 'X', isSysadmin: false, tokenVersion: 0, mustChangePassword: false };
    expect(await service.findOne('org', viewer)).toEqual({ id: 'org', _count: { datasets: 0, members: 1 } });
    for (const insider of [{ ...viewer, id: 'a' }, { ...viewer, isSysadmin: true }]) {
      expect(await service.findOne('org', insider)).toMatchObject({
        members: [{ role: 'ADMIN', user: { fullName: 'a', email: 'a@example.com' } }],
      });
    }
  });
});
