import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { sendExportFile } from '../export-response.js';
import { HarmonizerDownloadsService } from '../downloads/harmonizer-downloads.service.js';
import { ViewsService } from './views.service.js';
import { ExportsService } from './exports.service.js';
import { SurveyAccessService } from '../survey-access.service.js';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../auth/jwt-payload.interface.js';

function pageParams(limit?: string, offset?: string) {
  return {
    limit: limit !== undefined ? Number(limit) : undefined,
    offset: offset !== undefined ? Number(offset) : undefined,
  };
}

/** Harmonized views on screen, their downloads (also prepared as direct downloads) and the original file. */
@Controller('harmonizer')
@UseGuards(JwtAuthGuard)
export class ViewsController {
  constructor(
    private readonly downloads: HarmonizerDownloadsService,
    private readonly views: ViewsService,
    private readonly exports: ExportsService,
    private readonly access: SurveyAccessService,
  ) {}

  @Get('surveys/:surveyId/harmonized')
  async surveyHarmonized(
    @Param('surveyId') surveyId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('variables') variables?: string | string[],
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('hidden') hidden?: string | string[],
  ) {
    await this.access.assertCanReadSurvey(user, surveyId);
    return this.views.getSurveyHarmonized(
      surveyId,
      variables,
      pageParams(limit, offset),
      hidden,
    );
  }

  @Get('surveys/:surveyId/harmonized.:fmt')
  async surveyExport(
    @Param('surveyId') surveyId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('fmt') fmt: string,
    @Query('variables') variables: string | string[] | undefined,
    @Query('hidden') hidden: string | string[] | undefined,
    @Res() res: Response,
  ) {
    await this.access.assertCanReadSurvey(user, surveyId);
    sendExportFile(
      res,
      await this.exports.exportSurvey(surveyId, fmt, variables, { hidden }),
    );
  }

  /** Prepares the same file for a direct download (see HarmonizerDownloadsController). */
  @Post('surveys/:surveyId/harmonized.:fmt/download')
  async prepareSurveyExport(
    @Param('surveyId') surveyId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('fmt') fmt: string,
    @Query('variables') variables: string | string[] | undefined,
    @Query('hidden') hidden: string | string[] | undefined,
  ) {
    await this.access.assertCanReadSurvey(user, surveyId);
    return this.downloads.register(
      await this.exports.exportSurvey(surveyId, fmt, variables, { hidden }),
    );
  }

  @Get('datasets/:datasetId/harmonized')
  async datasetHarmonized(
    @Param('datasetId') datasetId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    await this.access.assertCanReadDataset(user, datasetId);
    return this.views.getDatasetHarmonized(
      datasetId,
      pageParams(limit, offset),
    );
  }

  @Get('datasets/:datasetId/harmonized.:fmt')
  async datasetExport(
    @Param('datasetId') datasetId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('fmt') fmt: string,
    @Res() res: Response,
  ) {
    await this.access.assertCanReadDataset(user, datasetId);
    sendExportFile(res, await this.exports.exportDataset(datasetId, fmt));
  }

  @Get('datasets/:datasetId/harmonized/quality')
  async datasetQuality(
    @Param('datasetId') datasetId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.access.assertCanReadDataset(user, datasetId);
    return this.views.getDatasetQuality(datasetId);
  }

  @Post('datasets/:datasetId/harmonized.:fmt/download')
  async prepareDatasetExport(
    @Param('datasetId') datasetId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('fmt') fmt: string,
  ) {
    await this.access.assertCanReadDataset(user, datasetId);
    return this.downloads.register(
      await this.exports.exportDataset(datasetId, fmt),
    );
  }

  @Get('datasets/:datasetId/original.csv')
  async datasetOriginal(
    @Param('datasetId') datasetId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    await this.access.assertCanReadDataset(user, datasetId);
    sendExportFile(res, await this.exports.exportOriginal(datasetId));
  }

  @Post('datasets/:datasetId/original.csv/download')
  async prepareDatasetOriginal(@Param('datasetId') datasetId: string, @CurrentUser() user: AuthenticatedUser) {
    await this.access.assertCanReadDataset(user, datasetId);
    return this.downloads.register(
      await this.exports.exportOriginal(datasetId),
    );
  }
}
