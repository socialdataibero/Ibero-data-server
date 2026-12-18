import {
  Controller,
  Get,
  Param,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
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

  @Get(':slug/resources/:resourceId/download')
  async download(
    @Param('slug') slug: string,
    @Param('resourceId') resourceId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { path, filename, size } = await this.publicDatasets.resourceFile(
      slug,
      resourceId,
    );
    // `attachment` encodes the name (accents, quotes) as RFC 6266 asks.
    res.attachment(filename);
    res.type('application/octet-stream');
    // The length lets the browser show how much is left.
    return new StreamableFile(createReadStream(path), { length: size });
  }
}
