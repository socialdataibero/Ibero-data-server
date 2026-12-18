import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { OrgRole } from '@prisma/client';
import { OrgRolesGuard } from '../../shared/guards/org-roles.guard.js';
import { DatasetAccessGuard } from '../../shared/guards/dataset-access.guard.js';
import { OrgRoles } from '../../shared/decorators/org-roles.decorator.js';
import { DownloadTokenGuard } from '../handoff/download-token.guard.js';
import { sendStoredFile } from '../file-downloads/stored-file.js';
import { ResourcesService } from './resources.service.js';

/** Sends the file with the session or a vistrace download token in `Authorization` (scripts, vistrace). */
@Controller('organizations/:organizationId/datasets/:datasetId/resources')
@UseGuards(DownloadTokenGuard, OrgRolesGuard, DatasetAccessGuard)
export class ResourcesDownloadController {
  constructor(private readonly resourcesService: ResourcesService) {}

  @Get(':resourceId/download')
  @OrgRoles(OrgRole.ADMIN, OrgRole.EDITOR, OrgRole.MEMBER)
  async download(
    @Param('datasetId') datasetId: string,
    @Param('resourceId') resourceId: string,
    @Res() res: Response,
  ) {
    sendStoredFile(
      res,
      await this.resourcesService.storedFile(datasetId, resourceId),
    );
  }
}
