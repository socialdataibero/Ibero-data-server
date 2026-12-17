import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DatasetsService } from './datasets.service.js';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateDatasetDto } from './dto/update-dataset.dto.js';

function makeDeps() {
  const datasets = new Map<string, any>();
  const analyses = new Map<string, any>();

  const prisma = {
    dataset: {
      findFirst: vi.fn(async ({ where }: any) => {
        const d = datasets.get(where.id);
        return d && d.organizationId === where.organizationId ? { ...d, resources: [], revisionOf: null, revisions: [], supersededBy: null } : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const d of datasets.values()) {
          if (where.revisionOfId !== undefined && d.revisionOfId === where.revisionOfId) {
            Object.assign(d, data);
            count++;
          }
          if (where.supersededById !== undefined && d.supersededById === where.supersededById) {
            Object.assign(d, data);
            count++;
          }
        }
        return { count };
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(datasets.get(where.id), data)),
      delete: vi.fn(async ({ where }: any) => {
        const d = datasets.get(where.id);
        datasets.delete(where.id);
        return d;
      }),
    },
    analysis: {
      findMany: vi.fn(async ({ where }: any) => [...analyses.values()].filter((a) => a.datasetId === where.datasetId)),
    },
  };

  const storage = { remove: vi.fn(async () => undefined), removeDir: vi.fn(async () => undefined) };

  return {
    prisma,
    storage,
    addDataset: (d: any) => datasets.set(d.id, d),
    addAnalysis: (a: any) => analyses.set(a.id, a),
    datasets,
  };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new DatasetsService(deps.prisma as any, deps.storage as any);
}

describe('DatasetsService.create', () => {
  it('returns 409 when the database rejects a duplicate slug', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError('Unique dataset slug', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const prisma = { dataset: { create: vi.fn().mockRejectedValue(conflict) } };
    const service = new DatasetsService(prisma as any, {} as any);
    await expect(service.create('org-1', { title: 'New dataset', slug: 'taken' }, 'user-1'))
      .rejects.toMatchObject({ status: 409, response: { code: 'dataset_slug_taken' } });
  });
});

describe('DatasetsService.remove', () => {
  it('borra el dataset, su carpeta completa de resources, y los archivos de sus análisis', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'd1', organizationId: 'org-1' });
    deps.addAnalysis({ id: 'an1', datasetId: 'd1', resultStorageKey: 'analyses/an1.parquet' });
    deps.addAnalysis({ id: 'an2', datasetId: 'd1', resultStorageKey: null });

    const service = makeService(deps);
    await service.remove('org-1', 'd1');

    expect(deps.datasets.has('d1')).toBe(false);
    expect(deps.storage.removeDir).toHaveBeenCalledWith('d1');
    expect(deps.storage.remove).toHaveBeenCalledWith('analyses/an1.parquet');
    expect(deps.storage.remove).toHaveBeenCalledTimes(1); // an2 sin resultStorageKey no cuenta
  });

  it('desengancha revisionOfId de un dataset hijo que apuntaba al borrado', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'padre', organizationId: 'org-1', supersededById: 'hijo' });
    deps.addDataset({ id: 'hijo', organizationId: 'org-1', revisionOfId: 'padre' });

    const service = makeService(deps);
    await service.remove('org-1', 'padre');

    expect(deps.datasets.get('hijo').revisionOfId).toBeNull();
  });

  it('desengancha supersededById de un dataset predecesor que apuntaba al borrado', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'padre', organizationId: 'org-1', supersededById: 'hijo' });
    deps.addDataset({ id: 'hijo', organizationId: 'org-1', revisionOfId: 'padre' });

    const service = makeService(deps);
    await service.remove('org-1', 'hijo');

    expect(deps.datasets.get('padre').supersededById).toBeNull();
  });

  it('rechaza borrar un dataset de OTRA organización', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'd1', organizationId: 'org-1' });

    const service = makeService(deps);
    await expect(service.remove('org-2', 'd1')).rejects.toBeInstanceOf(NotFoundException);
    expect(deps.datasets.has('d1')).toBe(true); // no se tocó
  });
});

describe('DatasetsService lists: who sees which datasets (SDI-87)', () => {
  function listWhere() {
    const prisma = {
      dataset: {
        count: vi.fn(async () => 0),
        findMany: vi.fn(async () => []),
      },
    };
    const service = new DatasetsService(prisma as any, {} as any);
    return { service, where: () => (prisma.dataset.findMany.mock.calls[0] as any)[0].where };
  }

  const visibleToUser = {
    OR: [{ visibility: 'PUBLIC' }, { organization: { members: { some: { userId: 'u1' } } } }],
  };

  it('a regular user sees PUBLIC datasets and those of their organizations, globally', async () => {
    const { service, where } = listWhere();
    await service.findAllGlobal({ id: 'u1', isSysadmin: false } as any);
    expect(where()).toEqual({ AND: [visibleToUser] });
  });

  it('a regular user browsing an organization gets the same rule', async () => {
    const { service, where } = listWhere();
    await service.findAllByOrganization('org-b', { id: 'u1', isSysadmin: false } as any, { q: 'enigh' });
    expect(where().AND).toEqual(expect.arrayContaining([{ organizationId: 'org-b' }, visibleToUser]));
  });

  it('lists only the datasets a regular user can edit when asked to, and every one to the sysadmin', async () => {
    const user = listWhere();
    await user.service.findAllGlobal({ id: 'u1', isSysadmin: false } as any, { editable: true });
    expect(user.where()).toEqual({
      AND: [{ organization: { members: { some: { userId: 'u1', role: { in: ['ADMIN', 'EDITOR'] } } } } }],
    });
    const sysadmin = listWhere();
    await sysadmin.service.findAllGlobal({ id: 'admin', isSysadmin: true } as any, { editable: true });
    expect(sysadmin.where()).toEqual({});
  });

  it('the sysadmin sees every dataset', async () => {
    const { service, where } = listWhere();
    await service.findAllGlobal({ id: 'admin', isSysadmin: true } as any);
    expect(where()).toEqual({});
  });
});

describe('DatasetsService.update (SDI-132)', () => {
  it('changes the metadata of a dataset in the organization, e.g. private to public', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'd1', organizationId: 'org-1', title: 'Old', visibility: 'PRIVATE' });
    const updated = await makeService(deps).update('org-1', 'd1', { title: 'New', visibility: 'PUBLIC' });
    expect(updated).toMatchObject({ title: 'New', visibility: 'PUBLIC' });
  });

  it('answers 404 for a dataset of another organization and changes nothing', async () => {
    const deps = makeDeps();
    deps.addDataset({ id: 'd1', organizationId: 'org-1', title: 'Old' });
    await expect(makeService(deps).update('org-2', 'd1', { title: 'New' })).rejects.toBeInstanceOf(NotFoundException);
    expect(deps.prisma.dataset.update).not.toHaveBeenCalled();
  });
});

describe('UpdateDatasetDto', () => {
  const check = async (body: object) =>
    (await validate(plainToInstance(UpdateDatasetDto, body))).map((e) => e.property);

  it('clears optional fields with null but never the title, visibility or tags', async () => {
    expect(await check({ description: null, sourceUrl: null, year: null })).toEqual([]);
    expect(await check({ title: null, visibility: null, tags: null })).toEqual(['title', 'visibility', 'tags']);
  });
});
