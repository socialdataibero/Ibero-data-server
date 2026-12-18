import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { EditVersionService, parseIfMatch } from '../../shared/edit-version/edit-version.service.js';

import { OrgRole } from '@prisma/client';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard.js';
import { OrgRolesGuard } from '../../shared/guards/org-roles.guard.js';
import { DatasetAccessGuard, type DatasetRequest } from '../../shared/guards/dataset-access.guard.js';
import { OrgRoles } from '../../shared/decorators/org-roles.decorator.js';
import { CurrentUser } from '../../shared/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { OP_CATALOG, stepsToInternal, toVistraceRecipe } from '../analysis/recipe.js';
import { ResourcesService } from '../datasets/resources.service.js';
import { HandoffService } from '../handoff/handoff.service.js';
import { FileDownloadsService } from '../file-downloads/file-downloads.service.js';
import { AnalysesService, type VistraceRecipe } from './analyses.service.js';
import { PreviewAnalysisDto } from './dto/preview-analysis.dto.js';
import { CreateAnalysisDto } from './dto/create-analysis.dto.js';

@Controller('organizations/:organizationId/datasets/:datasetId/analyses')
@UseGuards(JwtAuthGuard, OrgRolesGuard, DatasetAccessGuard)
export class AnalysesController {
  constructor(
    private readonly editVersions: EditVersionService,
    private readonly analysesService: AnalysesService,
    private readonly resourcesService: ResourcesService,
    private readonly handoffService: HandoffService,
    private readonly downloads: FileDownloadsService,
  ) {}

  @Get('operations')
  operations() {
    return OP_CATALOG;
  }

  @Get()
  findAll(@Param('datasetId') datasetId: string, @Req() req: DatasetRequest) {
    return this.analysesService.findAll(datasetId, req.datasetMember === true);
  }

  @Get(':analysisId')
  findOne(
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @Req() req: DatasetRequest,
  ) {
    return this.analysesService.findOne(datasetId, analysisId, req.datasetMember === true);
  }

  @Get(':analysisId/data')
  getData(
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @Req() req: DatasetRequest,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.analysesService.getData(datasetId, analysisId, req.datasetMember === true, {
      limit: limit !== undefined ? Number(limit) || undefined : undefined,
      offset: offset !== undefined ? Number(offset) || 0 : undefined,
    });
  }

  @Post('preview')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  preview(@Param('datasetId') datasetId: string, @Body() dto: PreviewAnalysisDto) {
    return this.analysesService.preview(datasetId, dto);
  }

  @Post()
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  create(
    @Param('datasetId') datasetId: string,
    @Body() dto: CreateAnalysisDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.analysesService.create(datasetId, dto, user.id);
  }

  @Patch(':analysisId')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  async update(
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @Body() dto: CreateAnalysisDto,
    @Headers('if-match') ifMatch?: string,
  ) {
    await this.editVersions.claim('analyses', analysisId, parseIfMatch(ifMatch), { column: 'datasetId', value: datasetId });
    return this.analysesService.update(datasetId, analysisId, dto);
  }

  @Delete(':analysisId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @OrgRoles(OrgRole.ADMIN)
  remove(@Param('datasetId') datasetId: string, @Param('analysisId') analysisId: string) {
    return this.analysesService.remove(datasetId, analysisId);
  }

  /** A link to download the result without the session (see FileDownloadsService). */
  @Post(':analysisId/download')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async prepareDownload(@Param('datasetId') datasetId: string, @Param('analysisId') analysisId: string) {
    return this.downloads.register(await this.analysesService.resultFile(datasetId, analysisId));
  }

  @Get(':analysisId/vistrace-handoff')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async vistraceHandoff(
    @Param('organizationId') organizationId: string,
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const analysis = await this.analysesService.findOne(datasetId, analysisId);
    const context = await this.resourcesService.handoffContext(organizationId, datasetId, user);
    const base = this.handoffService.apiBaseUrl();
    const resourceDownloadUrl = (resourceId: string) =>
      `${base}/organizations/${organizationId}/datasets/${datasetId}/resources/${resourceId}/download`;

    if (analysis.origin === 'VISTRACE') {
      const recipe = analysis.vistraceRecipe as unknown as VistraceRecipe | null;
      if (!recipe) {
        throw new BadRequestException({
          code: 'vistrace_recipe_missing',
          message: 'This analysis does not have a vistrace recipe.',
        });
      }
      const url = this.handoffService.buildCanvasHandoffUrl(
        user,
        {
          state: recipe.state,
          resultNodeId: recipe.resultNodeId,
          tables: recipe.tables.map((t) => ({ ...t, downloadUrl: resourceDownloadUrl(t.resourceId) })),
        },
        { ...context, resourceId: analysis.sourceResourceId, analysisId: analysis.id,
          analysisEditVersion: analysis.editVersion,
          analysisTitle: analysis.title,
          analysisSlug: analysis.slug,
          analysisFolder: analysis.folder,
          analysisVisibility: analysis.visibility,
          analysisDescription: analysis.description,
        },
      );
      return { url };
    }

    const sourceResource = await this.resourcesService.findOne(datasetId, analysis.sourceResourceId);
    const resultDownloadUrl = `${base}/organizations/${organizationId}/datasets/${datasetId}/analyses/${analysisId}/download`;

    // A template analysis keeps its template request, not steps: vistrace gets only its result.
    const steps = analysis.origin === 'TEMPLATE' ? [] : analysis.recipe;
    const recipe = stepsToInternal(steps as { op: string; params?: Record<string, unknown> }[]);
    const vistraceRecipe = toVistraceRecipe(recipe);

    const joinResources = await Promise.all(
      recipe.joins.map(async (join) => {
        const joinResource = await this.resourcesService.findOne(datasetId, join.resourceId);
        return {
          alias: join.alias,
          downloadUrl: resourceDownloadUrl(joinResource.id),
          filename: joinResource.filename,
        };
      }),
    );

    const url = this.handoffService.buildAnalysisHandoffUrl(
      user,
      { downloadUrl: resultDownloadUrl, filename: `${analysis.title}.parquet` },
      { downloadUrl: resourceDownloadUrl(sourceResource.id), filename: sourceResource.filename },
      vistraceRecipe,
      joinResources,
      { ...context, resourceId: sourceResource.id, resourceName: sourceResource.filename },
    );
    return { url };
  }
}
