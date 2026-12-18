import { Module } from '@nestjs/common';
import { FileDownloadsController } from './file-downloads.controller.js';
import { FileDownloadsService } from './file-downloads.service.js';

@Module({
  controllers: [FileDownloadsController],
  providers: [FileDownloadsService],
  exports: [FileDownloadsService],
})
export class FileDownloadsModule {}
