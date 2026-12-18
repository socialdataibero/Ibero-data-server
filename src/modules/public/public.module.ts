import { Module } from '@nestjs/common';
import { AnalysisModule } from '../analysis/analysis.module.js';
import { HandoffModule } from '../handoff/handoff.module.js';
import { PublicService } from './public.service.js';
import { PublicController } from './public.controller.js';
import { PublicDatasetsController } from './public-datasets.controller.js';
import { PublicDatasetsService } from './public-datasets.service.js';

@Module({
  imports: [AnalysisModule, HandoffModule],
  controllers: [PublicController, PublicDatasetsController],
  providers: [PublicService, PublicDatasetsService],
})
export class PublicModule {}
