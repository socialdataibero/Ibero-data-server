import { NotFoundException } from '@nestjs/common';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PublicDatasetsService } from './public-datasets.service.js';

const ORG = { id: 'org-1', slug: 'org-uno', name: 'Org Uno' };

function datasetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ds-1',
    organizationId: ORG.id,
    ownerId: 'user-1',
    title: 'Censo',
    slug: 'censo',
    description: 'Datos del censo',
    visibility: 'PUBLIC',
    survey: null,
    year: 2020,
    periodType: 'ANNUAL',
    sourceOrg: 'INEGI',
    sourceUrl: null,
    tags: ['censo'],
    licenseId: null,
    revision: 2,
    revisionOfId: 'ds-0',
    changelog: 'Corrige claves',
    supersededById: 'ds-2',
    editVersion: 3,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-02-01T00:00:00Z'),
    organization: ORG,
    _count: { resources: 1 },
    ...overrides,
  };
}

function makeService(storageRoot = '/nowhere') {
  const prisma = {
    dataset: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    resource: { findFirst: vi.fn() },
  };
  const storage = { resolvePath: (key: string) => join(storageRoot, key) };
  return {
    prisma,
    service: new PublicDatasetsService(prisma as any, storage as any),
  };
}

describe('PublicDatasetsService', () => {
  describe('search', () => {
    it('only looks among public datasets and pages within the limits', async () => {
      const { prisma, service } = makeService();
      prisma.dataset.count.mockResolvedValue(1);
      prisma.dataset.findMany.mockResolvedValue([datasetRow()]);

      const result = await service.search({
        q: ' 2020 ',
        org: 'org-uno',
        limit: 500,
        offset: -4,
      });

      const args = prisma.dataset.findMany.mock.calls[0][0];
      expect(args.where.visibility).toBe('PUBLIC');
      expect(args.where.organization).toEqual({ slug: 'org-uno' });
      expect(args.where.OR).toContainEqual({ year: 2020 });
      expect(args.take).toBe(100);
      expect(args.skip).toBe(0);
      expect(prisma.dataset.count.mock.calls[0][0].where).toEqual(args.where);
      expect(result.total).toBe(1);
    });

    it('answers in CKAN naming and leaves the owner out', async () => {
      const { prisma, service } = makeService();
      prisma.dataset.count.mockResolvedValue(1);
      prisma.dataset.findMany.mockResolvedValue([datasetRow()]);

      const [item] = (await service.search({})).items;

      expect(item).toEqual({
        id: 'ds-1',
        name: 'censo',
        title: 'Censo',
        notes: 'Datos del censo',
        type: 'dataset',
        organization: { id: 'org-1', name: 'org-uno', title: 'Org Uno' },
        tags: ['censo'],
        year: 2020,
        survey: null,
        period_type: 'ANNUAL',
        source_org: 'INEGI',
        source_url: null,
        license_id: null,
        revision: 2,
        num_resources: 1,
        metadata_created: '2026-01-01T00:00:00.000Z',
        metadata_modified: '2026-02-01T00:00:00.000Z',
      });
    });
  });

  describe('getBySlug', () => {
    it('gives the same 404 for a private dataset as for one that does not exist', async () => {
      const { prisma, service } = makeService();
      prisma.dataset.findFirst.mockResolvedValue(null);

      await expect(service.getBySlug('privado')).rejects.toMatchObject({
        response: { code: 'public_dataset_not_found' },
      });
      expect(prisma.dataset.findFirst.mock.calls[0][0].where).toEqual({
        slug: 'privado',
        visibility: 'PUBLIC',
      });
    });

    it('lists its files and only its public finished analyses', async () => {
      const { prisma, service } = makeService();
      prisma.dataset.findFirst.mockResolvedValue(
        datasetRow({
          resources: [
            {
              id: 'r-1',
              title: null,
              filename: 'censo.parquet',
              format: 'parquet',
              sizeBytes: 2048n,
              storageKey: 'ds-1/abc-censo.parquet',
              columns: [{ name: 'edad', type: 'BIGINT' }],
              sourceMetadata: { version: 2 },
              createdAt: new Date('2026-01-02T00:00:00Z'),
            },
          ],
          analyses: [{ slug: 'tasa', title: 'Tasa' }],
          revisionOf: {
            slug: 'censo-v1',
            title: 'Censo',
            revision: 1,
            visibility: 'PRIVATE',
          },
          supersededBy: {
            slug: 'censo-v3',
            title: 'Censo',
            revision: 3,
            visibility: 'PUBLIC',
          },
        }),
      );

      const detail = await service.getBySlug('censo');

      const include = prisma.dataset.findFirst.mock.calls[0][0].include;
      expect(include.analyses.where).toEqual({
        status: 'DONE',
        visibility: 'PUBLIC',
      });
      expect(detail.resources).toEqual([
        {
          id: 'r-1',
          name: 'censo.parquet',
          filename: 'censo.parquet',
          format: 'parquet',
          size: 2048,
          columns: [{ name: 'edad', type: 'BIGINT' }],
          created: '2026-01-02T00:00:00.000Z',
        },
      ]);
      expect(detail.analyses).toEqual([{ name: 'tasa', title: 'Tasa' }]);
      // A private revision is not named; a public one is.
      expect(detail.revision_of).toBeNull();
      expect(detail.superseded_by).toEqual({
        name: 'censo-v3',
        title: 'Censo',
        revision: 3,
      });
      expect(detail.changelog).toBe('Corrige claves');
      for (const key of [
        'ownerId',
        'owner',
        'editVersion',
        'organizationId',
        'visibility',
      ]) {
        expect(detail).not.toHaveProperty(key);
      }
      expect(JSON.stringify(detail)).not.toContain('abc-censo');
    });
  });

  describe('resourceFile', () => {
    let root: string;
    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), 'public-datasets-'));
      await writeFile(join(root, 'censo.parquet'), 'PAR1....PAR1');
    });
    afterAll(() => rm(root, { recursive: true, force: true }));

    it('gives the path, name and size of a file of a public dataset', async () => {
      const { prisma, service } = makeService(root);
      prisma.dataset.findFirst.mockResolvedValue({ id: 'ds-1' });
      prisma.resource.findFirst.mockResolvedValue({
        storageKey: 'censo.parquet',
        filename: 'Censo 2020.parquet',
      });

      await expect(service.resourceFile('censo', 'r-1')).resolves.toEqual({
        path: join(root, 'censo.parquet'),
        filename: 'Censo 2020.parquet',
        size: 12,
      });
      expect(prisma.dataset.findFirst.mock.calls[0][0].where).toEqual({
        slug: 'censo',
        visibility: 'PUBLIC',
      });
      expect(prisma.resource.findFirst.mock.calls[0][0].where).toEqual({
        id: 'r-1',
        datasetId: 'ds-1',
      });
    });

    it('refuses a private dataset before looking at its files', async () => {
      const { prisma, service } = makeService(root);
      prisma.dataset.findFirst.mockResolvedValue(null);

      await expect(
        service.resourceFile('privado', 'r-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.resource.findFirst).not.toHaveBeenCalled();
    });

    it('refuses a file of another dataset and a file missing from storage', async () => {
      const { prisma, service } = makeService(root);
      prisma.dataset.findFirst.mockResolvedValue({ id: 'ds-1' });
      prisma.resource.findFirst.mockResolvedValueOnce(null);
      await expect(service.resourceFile('censo', 'otro')).rejects.toMatchObject(
        {
          response: { code: 'resource_not_found' },
        },
      );

      prisma.resource.findFirst.mockResolvedValueOnce({
        storageKey: 'borrado.parquet',
        filename: 'x.parquet',
      });
      await expect(service.resourceFile('censo', 'r-2')).rejects.toMatchObject({
        response: { code: 'resource_file_missing' },
      });
    });
  });
});
