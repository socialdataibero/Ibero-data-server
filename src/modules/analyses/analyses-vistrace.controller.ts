import { Body, Controller, Headers, Param, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { OrgRole } from '@prisma/client';
import { OrgRolesGuard } from '../../shared/guards/org-roles.guard.js';
import { DatasetAccessGuard } from '../../shared/guards/dataset-access.guard.js';
import { OrgRoles } from '../../shared/decorators/org-roles.decorator.js';
import { CurrentUser } from '../../shared/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { PublishTokenGuard } from '../handoff/publish-token.guard.js';
import { EditVersionService, parseIfMatch } from '../../shared/edit-version/edit-version.service.js';
import { AnalysesService } from './analyses.service.js';
import { SaveVistraceAnalysisDto } from './dto/save-vistrace-analysis.dto.js';

const MAX_RESULT_BYTES = 500 * 1024 * 1024;

@Controller('organizations/:organizationId/datasets/:datasetId/analyses/vistrace')
@UseGuards(PublishTokenGuard, OrgRolesGuard, DatasetAccessGuard)
export class AnalysesVistraceController {
  constructor(
    private readonly analysesService: AnalysesService,
    private readonly editVersions: EditVersionService,
  ) {}

  @Post()
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_RESULT_BYTES } }))
  create(
    @Param('datasetId') datasetId: string,
    @Body() dto: SaveVistraceAnalysisDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.analysesService.createFromVistrace(datasetId, dto, file, user.id);
  }

  @Put(':analysisId')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR)
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_RESULT_BYTES } }))
  async update(
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @Body() dto: SaveVistraceAnalysisDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Headers('if-match') ifMatch?: string,
  ) {
    // Bump the edit version so Ibero pages opened before this publish get 409 instead of overwriting it.
    await this.editVersions.claim('analyses', analysisId, parseIfMatch(ifMatch), { column: 'datasetId', value: datasetId });
    return this.analysesService.updateFromVistrace(datasetId, analysisId, dto, file);
  }
}
