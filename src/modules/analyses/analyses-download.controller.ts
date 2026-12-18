import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { OrgRole } from '@prisma/client';
import { OrgRolesGuard } from '../../shared/guards/org-roles.guard.js';
import { DatasetAccessGuard } from '../../shared/guards/dataset-access.guard.js';
import { OrgRoles } from '../../shared/decorators/org-roles.decorator.js';
import { DownloadTokenGuard } from '../handoff/download-token.guard.js';
import { sendStoredFile } from '../file-downloads/stored-file.js';
import { AnalysesService } from './analyses.service.js';

/** Sends the result with the session or a vistrace download token in `Authorization` (scripts, vistrace). */
@Controller('organizations/:organizationId/datasets/:datasetId/analyses')
@UseGuards(DownloadTokenGuard, OrgRolesGuard, DatasetAccessGuard)
export class AnalysesDownloadController {
  constructor(private readonly analysesService: AnalysesService) {}

  @Get(':analysisId/download')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async download(
    @Param('datasetId') datasetId: string,
    @Param('analysisId') analysisId: string,
    @Res() res: Response,
  ) {
    sendStoredFile(
      res,
      await this.analysesService.resultFile(datasetId, analysisId),
    );
  }
}
