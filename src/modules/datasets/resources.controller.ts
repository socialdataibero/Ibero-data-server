import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { OrgRole } from '@prisma/client';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard.js';
import { OrgRolesGuard } from '../../shared/guards/org-roles.guard.js';
import { DatasetAccessGuard } from '../../shared/guards/dataset-access.guard.js';
import { OrgRoles } from '../../shared/decorators/org-roles.decorator.js';
import { CurrentUser } from '../../shared/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { AnalysisService } from '../analysis/analysis.service.js';
import { HandoffService } from '../handoff/handoff.service.js';
import { SurveyAccessService } from '../harmonizer/survey-access.service.js';
import { FileDownloadsService } from '../file-downloads/file-downloads.service.js';
import { ResourcesService } from './resources.service.js';
import { RunQueryDto } from './dto/run-query.dto.js';
import { AttachHarmonizedDto } from './dto/attach-harmonized.dto.js';
import { UpdateResourceDto } from './dto/update-resource.dto.js';

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

@Controller('organizations/:organizationId/datasets/:datasetId/resources')
@UseGuards(JwtAuthGuard, OrgRolesGuard, DatasetAccessGuard)
export class ResourcesController {
  constructor(
    private readonly resourcesService: ResourcesService,
    private readonly analysisService: AnalysisService,
    private readonly handoffService: HandoffService,
    private readonly surveyAccess: SurveyAccessService,
    private readonly downloads: FileDownloadsService,
  ) {}

  @Get()
  findAll(@Param('datasetId') datasetId: string) {
    return this.resourcesService.findAll(datasetId);
  }

  @Post()
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_UPLOAD_BYTES },
    }),
  )
  upload(@Param('datasetId') datasetId: string, @UploadedFile() file?: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException({
        code: 'file_required',
        message: 'Missing file (field "file").',
      });
    }
    return this.resourcesService.upload(datasetId, file);
  }

  /**
   * A harmonized view of the survey harmonizer, saved as a resource by the server. It takes a role that edits in both
   * places: `OrgRoles` checks the dataset's organization, and `surveyAccess` the survey's.
   */
  @Post('from-harmonizer')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  async attachHarmonized(
    @Param('datasetId') datasetId: string,
    @Body() dto: AttachHarmonizedDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (dto.editionId) await this.surveyAccess.assertCanSaveDatasetView(user, dto.editionId);
    if (dto.surveyId) await this.surveyAccess.assertCanSaveSurveyView(user, dto.surveyId);
    return this.resourcesService.attachHarmonized(datasetId, dto);
  }

  @Patch(':resourceId')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  update(
    @Param('datasetId') datasetId: string,
    @Param('resourceId') resourceId: string,
    @Body() dto: UpdateResourceDto,
  ) {
    return this.resourcesService.updateTitle(datasetId, resourceId, dto.title);
  }

  /** Whether the harmonizer changed after the resource was saved from it. */
  @Get(':resourceId/source-status')
  sourceStatus(@Param('datasetId') datasetId: string, @Param('resourceId') resourceId: string) {
    return this.resourcesService.sourceStatus(datasetId, resourceId);
  }

  /** A link to download the file without the session (see FileDownloadsService). */
  @Post(':resourceId/download')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async prepareDownload(
    @Param('datasetId') datasetId: string,
    @Param('resourceId') resourceId: string,
  ) {
    return this.downloads.register(await this.resourcesService.storedFile(datasetId, resourceId));
  }

  @Post(':resourceId/query')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async query(
    @Param('datasetId') datasetId: string,
    @Param('resourceId') resourceId: string,
    @Body() dto: RunQueryDto,
  ) {
    const filePath = await this.resourcesService.resolveFilePath(datasetId, resourceId);
    return this.analysisService.runQuery(filePath, dto.sql);
  }

  @Get(':resourceId/vistrace-handoff')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async vistraceHandoff(
    @Param('organizationId') organizationId: string,
    @Param('datasetId') datasetId: string,
    @Param('resourceId') resourceId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const resource = await this.resourcesService.findOne(datasetId, resourceId);
    const context = await this.resourcesService.handoffContext(organizationId, datasetId, user);
    const downloadUrl = this.downloadUrl(organizationId, datasetId, resourceId);
    return {
      url: this.handoffService.buildResourceHandoffUrl(user, downloadUrl, resource.filename, {
        ...context,
        resourceId: resource.id,
        resourceName: resource.filename,
      }),
    };
  }

  private downloadUrl(organizationId: string, datasetId: string, resourceId: string): string {
    return `${this.handoffService.apiBaseUrl()}/organizations/${organizationId}/datasets/${datasetId}/resources/${resourceId}/download`;
  }
}
