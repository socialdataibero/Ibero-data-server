import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sendStoredFile } from '../file-downloads/stored-file.js';
import { PublicDatasetsService } from './public-datasets.service.js';

/** Public datasets, with no session: search, see and download their files. */
@Controller('public/datasets')
export class PublicDatasetsController {
  constructor(private readonly publicDatasets: PublicDatasetsService) {}

  @Get()
  search(
    @Query('q') q?: string,
    @Query('org') org?: string,
    @Query('sort') sort?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.publicDatasets.search({
      q,
      org,
      sort,
      limit: limit !== undefined ? Number(limit) : undefined,
      offset: offset !== undefined ? Number(offset) : undefined,
    });
  }

  @Get(':slug')
  getBySlug(@Param('slug') slug: string) {
    return this.publicDatasets.getBySlug(slug);
  }

  /** With its size and the name encoded as RFC 6266 asks (accents, quotes). */
  @Get(':slug/resources/:resourceId/download')
  async download(
    @Param('slug') slug: string,
    @Param('resourceId') resourceId: string,
    @Res() res: Response,
  ): Promise<void> {
    sendStoredFile(
      res,
      await this.publicDatasets.resourceFile(slug, resourceId),
    );
  }
}
