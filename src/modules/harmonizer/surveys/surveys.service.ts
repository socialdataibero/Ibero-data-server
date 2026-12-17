import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { LocalStorageService } from '../../storage/local-storage.service.js';
import type { CreateSurveyDto } from '../dto/create-survey.dto.js';
import type { UpdateSurveyDto } from '../dto/update-survey.dto.js';
import { EditionFilesService } from '../editions/edition-files.service.js';
import type {
  ListSurveysParams,
  SurveyList,
  SurveyOrganizationOption,
  SurveySummary,
} from '../harmonizer-types.js';
import { HarmonizerLookupService } from '../lookup.service.js';
import { surveyOrganizationAlreadySet } from '../survey-access.service.js';
import {
  byRecentUpload,
  organizationWhere,
  parseSurveySort,
  parseSurveyStatuses,
  statusWhere,
  surveyOrderBy,
  surveySearchWhere,
  type SurveyMappingFlags,
} from './survey-list.js';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT);
}

/** What a list row needs: its editions (by year, then upload) with their mapping count, and the owner's name. */
const SUMMARY_INCLUDE = {
  organization: { select: { id: true, name: true } },
  datasets: {
    orderBy: [{ year: 'asc' }, { createdAt: 'asc' }],
    include: { _count: { select: { mappings: true } } },
  },
} satisfies Prisma.HarmonizerSurveyInclude;

type SurveyWithSummary = Prisma.HarmonizerSurveyGetPayload<{ include: typeof SUMMARY_INCLUDE }>;

function toSurveySummary(s: SurveyWithSummary): SurveySummary {
  return {
    id: s.id,
    name: s.name,
    description: s.description,
    shortName: s.shortName,
    organizationId: s.organizationId,
    organization: s.organization,
    datasets: s.datasets.map((d) => ({
      id: d.id,
      name: d.name,
      year: d.year,
      rowCount: d.rowCount,
      mappedColumns: d._count.mappings,
      totalColumns: d.columns.length,
    })),
  };
}

/** Surveys: list, create, rename and describe, delete with everything in them. */
@Injectable()
export class SurveysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalStorageService,
    private readonly lookup: HarmonizerLookupService,
    private readonly files: EditionFilesService,
  ) {}

  async listSurveys(params: ListSurveysParams = {}): Promise<SurveyList> {
    const limit = clampLimit(params.limit);
    const offset = Math.max(params.offset ?? 0, 0);
    const sort = parseSurveySort(params.sort);
    const statuses = parseSurveyStatuses(params.status);
    const flags = statuses.some((s) => s !== 'empty') ? await this.mappingFlags() : [];
    const filters = [
      params.where,
      organizationWhere(params.organizationId),
      surveySearchWhere(params.q),
      statusWhere(statuses, flags),
    ].filter((f): f is Prisma.HarmonizerSurveyWhereInput => f !== undefined);
    const where: Prisma.HarmonizerSurveyWhereInput = filters.length > 0 ? { AND: filters } : {};

    const [total, surveys, organizations] = await Promise.all([
      this.prisma.harmonizerSurvey.count({ where }),
      sort === 'recent'
        ? this.recentPage(where, limit, offset)
        : this.prisma.harmonizerSurvey.findMany({
            where,
            orderBy: surveyOrderBy(sort),
            take: limit,
            skip: offset,
            include: SUMMARY_INCLUDE,
          }),
      this.organizationOptions(params.where),
    ]);
    return { total, items: surveys.map(toSurveySummary), organizations };
  }

  /** `recent` needs the newest upload of each survey, which Prisma cannot order by: sort here. */
  private async recentPage(where: Prisma.HarmonizerSurveyWhereInput, limit: number, offset: number) {
    const all = await this.prisma.harmonizerSurvey.findMany({
      where,
      select: {
        id: true,
        name: true,
        createdAt: true,
        datasets: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    const ids = all
      .map((s) => ({ ...s, lastUploadAt: s.datasets[0]?.createdAt ?? null }))
      .sort(byRecentUpload)
      .slice(offset, offset + limit)
      .map((s) => s.id);
    const page = await this.prisma.harmonizerSurvey.findMany({
      where: { id: { in: ids } },
      include: SUMMARY_INCLUDE,
    });
    const position = new Map(ids.map((id, index) => [id, index]));
    return page.sort((a, b) => position.get(a.id)! - position.get(b.id)!);
  }

  /**
   * For each survey with editions, whether an edition has no mapped column and whether one maps
   * only some (the counts `mappedColumns`/`totalColumns` of the list, computed in the database).
   */
  private mappingFlags(): Promise<SurveyMappingFlags[]> {
    return this.prisma.$queryRaw<SurveyMappingFlags[]>`
      SELECT d."surveyId" AS "surveyId",
             bool_or(coalesce(m.n, 0) = 0) AS "hasUnmapped",
             bool_or(coalesce(m.n, 0) > 0
                     AND NOT (cardinality(d.columns) > 0 AND coalesce(m.n, 0) >= cardinality(d.columns))) AS "hasPartial"
      FROM harmonizer_datasets d
      LEFT JOIN (SELECT "datasetId", count(*)::int AS n FROM harmonizer_mappings GROUP BY "datasetId") m
        ON m."datasetId" = d.id
      GROUP BY d."surveyId"`;
  }

  /** Owners of the readable surveys with how many each has, by name; no organization last. */
  private async organizationOptions(
    readable: Prisma.HarmonizerSurveyWhereInput | undefined,
  ): Promise<SurveyOrganizationOption[]> {
    const groups = await this.prisma.harmonizerSurvey.groupBy({
      by: ['organizationId'],
      where: readable ?? {},
      _count: { _all: true },
    });
    const ids = groups.map((g) => g.organizationId).filter((id): id is string => id !== null);
    const names = new Map(
      (
        await this.prisma.organization.findMany({
          where: { id: { in: ids } },
          select: { id: true, name: true },
        })
      ).map((o) => [o.id, o.name]),
    );
    return groups
      .map((g) => ({
        id: g.organizationId,
        name: g.organizationId === null ? null : (names.get(g.organizationId) ?? null),
        surveys: g._count._all,
      }))
      .sort((a, b) =>
        a.id === null ? 1 : b.id === null ? -1 : (a.name ?? '').localeCompare(b.name ?? '', 'es'),
      );
  }

  async createSurvey(dto: CreateSurveyDto, createdById: string) {
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException({
        code: 'survey_name_required',
        message: 'The survey name cannot be empty.',
      });
    }
    const existing = await this.prisma.harmonizerSurvey.findUnique({
      where: { name },
    });
    if (existing) {
      throw new ConflictException({
        code: 'survey_name_taken',
        message: `A survey named "${name}" already exists.`,
        params: { name },
      });
    }
    const created = await this.prisma.harmonizerSurvey.create({
      data: {
        name,
        description: dto.description?.trim() || null,
        shortName: dto.shortName?.trim() || null,
        organizationId: dto.organizationId,
        createdById,
      },
    });
    return this.toSurveyDto(created);
  }

  async removeSurvey(surveyId: string): Promise<void> {
    const survey = await this.lookup.getSurvey(surveyId);
    const datasets = await this.prisma.harmonizerDataset.findMany({
      where: { surveyId },
      select: { id: true, name: true },
    });
    // Las ediciones, los mapeos y las canónicas se borran en cascada; los
    // Parquet crudos no, porque viven en disco.
    const aside = await this.files.setAsideRawFiles(
      datasets,
      (edition) =>
        `No se borró la encuesta «${survey.name}» porque el archivo de datos de su edición «${edition}» está en uso por otro programa (por ejemplo, abierto o copiándose en un respaldo). No se borró ninguna edición. Ciérralo e inténtalo de nuevo.`,
    );
    try {
      await this.prisma.harmonizerSurvey.delete({ where: { id: surveyId } });
    } catch (err) {
      await this.files.restoreRawFiles(aside);
      throw err;
    }
    await Promise.all(aside.map((key) => this.storage.remove(key)));
  }

  async updateSurvey(surveyId: string, dto: UpdateSurveyDto) {
    const survey = await this.lookup.getSurvey(surveyId);
    const data: Prisma.HarmonizerSurveyUpdateInput = {};

    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) {
        throw new BadRequestException({
          code: 'survey_name_required',
          message: 'The survey name cannot be empty.',
        });
      }
      if (name !== survey.name) {
        const existing = await this.prisma.harmonizerSurvey.findUnique({
          where: { name },
        });
        if (existing) {
          throw new ConflictException({
            code: 'survey_name_taken',
            message: `A survey named "${name}" already exists.`,
            params: { name },
          });
        }
        data.name = name;
      }
    }

    if (dto.description !== undefined) {
      data.description = dto.description.trim() || null;
    }

    if (dto.shortName !== undefined) {
      data.shortName = dto.shortName.trim() || null;
    }

    const assigns = !!dto.organizationId && dto.organizationId !== survey.organizationId;
    if (assigns) data.organization = { connect: { id: dto.organizationId! } };

    try {
      const updated = await this.prisma.harmonizerSurvey.update({
        // Assigned only while it still has no owner: of two assignments at once, one wins and the other gets the 409.
        where: { id: surveyId, ...(assigns ? { organizationId: null } : {}) },
        data,
      });
      return this.toSurveyDto(updated);
    } catch (err) {
      if (
        assigns &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2025' &&
        (await this.lookup.getSurvey(surveyId)).organizationId !== null
      ) {
        throw surveyOrganizationAlreadySet();
      }
      throw err;
    }
  }

  toSurveyDto(survey: {
    id: string;
    name: string;
    description: string | null;
    shortName: string | null;
    organizationId: string | null;
  }) {
    return {
      id: survey.id,
      name: survey.name,
      description: survey.description,
      shortName: survey.shortName,
      organizationId: survey.organizationId,
    };
  }
}
