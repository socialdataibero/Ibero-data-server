import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service.js';
import { EditVersionService } from '../../shared/edit-version/edit-version.service.js';

@Global()
@Module({
  providers: [PrismaService, EditVersionService],
  exports: [PrismaService, EditVersionService],
})
export class PrismaModule {}
