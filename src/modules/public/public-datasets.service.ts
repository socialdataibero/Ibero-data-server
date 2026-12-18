import { Injectable, NotFoundException } from '@nestjs/common';
import { stat } from 'node:fs/promises';
import { DatasetVisibility, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 100;

/** A public dataset as a visitor sees it, in CKAN naming like the analysis catalog. No owner. */
export interface PublicDatasetSummary {
  id: string;
  /** The slug. */
  name: string;
  title: string;
  /** The description. */
  notes: string | null;
  type: 'dataset';
  organization: { id: string; name: string; title: string };
  tags: string[];
  year: number | null;
  survey: string | null;
  period_type: string | null;
  source_org: string | null;
  source_url: string | null;
  license_id: string | null;
  revision: number;
  num_resources: number;
  metadata_created: string;
  metadata_modified: string;
}

/** Another revision of the dataset, named only when it is public too. */
export interface PublicDatasetLink {
  name: string;
  title: string;
  revision: number;
}

export interface PublicDatasetResource {
  id: string;
  name: string;
  filename: string;
  format: string;
  size: number;
  /** Columns of the Parquet as `[{ name, type }]`, when they were read at upload. */
  columns: unknown;
  created: string;
}

export interface PublicDatasetDetail extends PublicDatasetSummary {
  changelog: string | null;
  revision_of: PublicDatasetLink | null;
  superseded_by: PublicDatasetLink | null;
  resources: PublicDatasetResource[];
  /** Its public analyses, by catalog slug (`/public/catalog/:name`). */
  analyses: { name: string; title: string }[];
}

const PUBLIC = DatasetVisibility.PUBLIC;
const LINK_SELECT = {
  slug: true,
  title: true,
  revision: true,
  visibility: true,
} as const;
const SUMMARY_INCLUDE = {
  organization: { select: { id: true, slug: true, name: true } },
  _count: { select: { resources: true } },
} as const;

type SummaryRow = Prisma.DatasetGetPayload<{ include: typeof SUMMARY_INCLUDE }>;

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = Number.isFinite(value) ? Math.trunc(value as number) : fallback;
  return Math.min(Math.max(n, min), max);
}

function notFound(): NotFoundException {
  // The same answer for a private dataset and one that does not exist: a visitor cannot tell them apart.
  return new NotFoundException({
    code: 'public_dataset_not_found',
    message: 'That dataset was not found among the public datasets.',
  });
}

function link(
  dataset: {
    slug: string;
    title: string;
    revision: number;
    visibility: DatasetVisibility;
  } | null,
) {
  return dataset?.visibility === PUBLIC
    ? { name: dataset.slug, title: dataset.title, revision: dataset.revision }
    : null;
}

/**
 * Public datasets without a session (permisos.md, M10): search, see and download their files. Only
 * that (A5): no SQL, no steps and no vistrace, which stay with the members and with public analyses.
 */
@Injectable()
export class PublicDatasetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalStorageService,
  ) {}

  private toSummary(dataset: SummaryRow): PublicDatasetSummary {
    return {
      id: dataset.id,
      name: dataset.slug,
      title: dataset.title,
      notes: dataset.description,
      type: 'dataset',
      organization: {
        id: dataset.organization.id,
        name: dataset.organization.slug,
        title: dataset.organization.name,
      },
      tags: dataset.tags,
      year: dataset.year,
      survey: dataset.survey,
      period_type: dataset.periodType,
      source_org: dataset.sourceOrg,
      source_url: dataset.sourceUrl,
      license_id: dataset.licenseId,
      revision: dataset.revision,
      num_resources: dataset._count.resources,
      metadata_created: dataset.createdAt.toISOString(),
      metadata_modified: dataset.updatedAt.toISOString(),
    };
  }

  private orderBy(sort?: string): Prisma.DatasetOrderByWithRelationInput[] {
    switch (sort) {
      case 'title-asc':
        return [{ title: 'asc' }, { id: 'asc' }];
      case 'title-desc':
        return [{ title: 'desc' }, { id: 'asc' }];
      case 'recent':
      default:
        return [{ updatedAt: 'desc' }, { id: 'asc' }];
    }
  }

  async search(params: {
    q?: string;
    org?: string;
    sort?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ total: number; items: PublicDatasetSummary[] }> {
    const q = (params.q ?? '').trim();
    const org = (params.org ?? '').trim();
    const limit = clampInt(params.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = clampInt(params.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const year = /^\d{4}$/.test(q) ? Number(q) : undefined;
    const where: Prisma.DatasetWhereInput = {
      visibility: PUBLIC,
      ...(org ? { organization: { slug: org } } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
              { sourceOrg: { contains: q, mode: 'insensitive' } },
              { tags: { has: q } },
              ...(year !== undefined ? [{ year }] : []),
              { organization: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [total, datasets] = await Promise.all([
      this.prisma.dataset.count({ where }),
      this.prisma.dataset.findMany({
        where,
        include: SUMMARY_INCLUDE,
        orderBy: this.orderBy(params.sort),
        take: limit,
        skip: offset,
      }),
    ]);
    return { total, items: datasets.map((dataset) => this.toSummary(dataset)) };
  }

  async getBySlug(slug: string): Promise<PublicDatasetDetail> {
    const dataset = await this.prisma.dataset.findFirst({
      where: { slug, visibility: PUBLIC },
      include: {
        ...SUMMARY_INCLUDE,
        resources: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        analyses: {
          where: { status: 'DONE', visibility: PUBLIC },
          select: { slug: true, title: true },
          orderBy: { title: 'asc' },
        },
        revisionOf: { select: LINK_SELECT },
        supersededBy: { select: LINK_SELECT },
      },
    });
    if (!dataset) throw notFound();

    return {
      ...this.toSummary(dataset),
      changelog: dataset.changelog,
      revision_of: link(dataset.revisionOf),
      superseded_by: link(dataset.supersededBy),
      resources: dataset.resources.map((resource) => ({
        id: resource.id,
        name: resource.title ?? resource.filename,
        filename: resource.filename,
        format: resource.format,
        size: Number(resource.sizeBytes),
        columns: resource.columns ?? null,
        created: resource.createdAt.toISOString(),
      })),
      analyses: dataset.analyses.map((analysis) => ({
        name: analysis.slug,
        title: analysis.title,
      })),
    };
  }

  /** Path and name of one file of a public dataset, checked to be in storage before streaming it. */
  async resourceFile(
    slug: string,
    resourceId: string,
  ): Promise<{ path: string; filename: string; size: number }> {
    const dataset = await this.prisma.dataset.findFirst({
      where: { slug, visibility: PUBLIC },
      select: { id: true },
    });
    if (!dataset) throw notFound();
    const resource = await this.prisma.resource.findFirst({
      where: { id: resourceId, datasetId: dataset.id },
      select: { storageKey: true, filename: true },
    });
    if (!resource) {
      throw new NotFoundException({
        code: 'resource_not_found',
        message: 'Resource not found in this dataset.',
      });
    }
    const path = this.storage.resolvePath(resource.storageKey);
    const size = await stat(path).then(
      (file) => file.size,
      () => {
        throw new NotFoundException({
          code: 'resource_file_missing',
          message: "This resource's file is no longer in storage.",
        });
      },
    );
    return { path, filename: resource.filename, size };
  }
}
