import { BadRequestException, Injectable } from '@nestjs/common';
import { AnalysisService } from '../analysis/analysis.service.js';
import { parseSourceMetadata } from '../harmonizer/source-metadata.js';
import { ResourcesService } from '../datasets/resources.service.js';
import { templateMetadata } from './template-metadata.js';
import { availableCriteria } from './criteria.js';
import { listTemplates } from './template-catalog.js';
import { runTemplate, type TemplateRequest } from './template-run.js';
import { templateTable } from './template-table.js';
import { AnalysesService, type TemplateAnalysisMeta } from '../analyses/analyses.service.js';
import { QualityCache } from './quality-cache.js';
import { resourceQuality } from './resource-quality.js';

@Injectable()
export class AnalysisTemplatesService {
  private readonly qualityCache = new QualityCache();

  constructor(
    private readonly resources: ResourcesService,
    private readonly analysis: AnalysisService,
    private readonly analyses: AnalysesService,
  ) {}

  /**
   * Every template, with the columns of the resource each input can take, or why it cannot be
   * used, read from its source metadata (`templateMetadata`). `editions` lists the editions of the
   * file; with several, the analysis must choose one (`edition` in the preview), and the listing
   * is that of `editionId` or, without it, of the first one. `criteria` are the definitions of
   * indigenous population that edition can compute (`criteria.ts`).
   */
  async list(datasetId: string, resourceId: string, editionId?: string) {
    const resource = await this.resources.findOne(datasetId, resourceId);
    const metadata = templateMetadata(parseSourceMetadata(resource.sourceMetadata), editionId, {
      pickFirst: true,
    });
    return {
      resourceId: resource.id,
      source: metadata
        ? { title: metadata.title, design: metadata.design, unitPlural: metadata.unitPlural }
        : null,
      editions: metadata?.editions ?? [],
      criteria: metadata
        ? availableCriteria(metadata).map(({ id, label, sources, column }) => ({
            id,
            label,
            sources,
            universe: column.universe ?? null,
          }))
        : [],
      templates: listTemplates(metadata),
    };
  }

  /**
   * Valid, "not specified" and "no aplica" records of `columns` (or of every column). Each count
   * reads the whole file, so the ones already made are kept (`QualityCache`).
   */
  async quality(
    datasetId: string,
    resourceId: string,
    { edition: editionId, columns: asked, signal }: { edition?: string; columns?: string[]; signal?: AbortSignal } = {},
  ) {
    const resource = await this.resources.findOne(datasetId, resourceId);
    const path = await this.resources.resolveFilePath(datasetId, resourceId);
    const metadata = parseSourceMetadata(resource.sourceMetadata);
    const schema = metadata?.columns.length ? [] : await this.analysis.describeSchema(path);
    const names = (metadata?.columns.length ? metadata.columns : schema).map((c) => c.name);
    const unknown = asked?.filter((name) => !names.includes(name)) ?? [];
    if (unknown.length > 0) {
      throw new BadRequestException({
        code: 'resource_quality_column_unknown',
        message: `This resource has no column ${unknown.map((name) => `"${name}"`).join(', ')}.`,
        params: { columns: unknown },
      });
    }
    const wanted = asked ? names.filter((name) => asked.includes(name)) : names;
    const known = this.qualityCache.get(resourceId, editionId);
    const missing = new Set(wanted.filter((name) => !known.has(name)));
    if (missing.size > 0) {
      const counted = await resourceQuality(
        metadata,
        schema,
        editionId,
        (queries) => this.analysis.runInternalQueries(path, queries, null, signal),
        missing,
      );
      this.qualityCache.add(resourceId, editionId, counted);
    }
    const counts = this.qualityCache.get(resourceId, editionId);
    return { columns: wanted.flatMap((name) => counts.get(name) ?? []) };
  }

  /** Runs a template over a resource without saving anything. */
  async preview(datasetId: string, resourceId: string, request: TemplateRequest, signal?: AbortSignal) {
    const resource = await this.resources.findOne(datasetId, resourceId);
    const metadata = templateMetadata(parseSourceMetadata(resource.sourceMetadata), request.edition);
    const path = await this.resources.resolveFilePath(datasetId, resourceId);
    return runTemplate(request, metadata, (queries, filter) =>
      this.analysis.runInternalQueries(path, queries, filter, signal),
    );
  }

  /** Runs a template again on the server and saves its result as an analysis of the dataset. */
  async publish(
    datasetId: string,
    resourceId: string,
    request: TemplateRequest,
    meta: Omit<TemplateAnalysisMeta, 'sourceResourceId'>,
    userId: string,
  ) {
    const result = await this.preview(datasetId, resourceId, request);
    return this.analyses.createFromTemplate(
      datasetId,
      { ...meta, sourceResourceId: resourceId },
      { templateId: result.template.id, version: result.template.version, request },
      templateTable(result),
      userId,
    );
  }
}
