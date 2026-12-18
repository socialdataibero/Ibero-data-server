import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { FileDownloadsService } from './file-downloads.service.js';
import { sendStoredFile } from './stored-file.js';

/**
 * A download link (`POST .../download` of a resource or an analysis). No session: the browser
 * opens this link directly, and the token in it is the permission (random, once, 15 minutes).
 */
@Controller('downloads')
export class FileDownloadsController {
  constructor(private readonly downloads: FileDownloadsService) {}

  @Get(':token')
  async download(
    @Param('token') token: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.downloads.take(token);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    sendStoredFile(res, file);
  }
}
