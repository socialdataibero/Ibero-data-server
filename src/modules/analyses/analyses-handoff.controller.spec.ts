import { AnalysesController } from './analyses.controller.js';
import { HandoffService } from '../handoff/handoff.service.js';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

it('carries the opened analysis edit version and result node through the canvas handoff', async () => {
  const handoff = new HandoffService(new JwtService({ secret: 'test-secret' }),
    new ConfigService({ API_BASE_URL: 'http://localhost:3200', VISTRACE_URL: 'http://localhost:4401' }), {} as any);
  const analyses = { findOne: vi.fn(async () => ({
    id: 'an-1', origin: 'VISTRACE', editVersion: 3, title: 'Analysis',
    sourceResourceId: 'r1', vistraceRecipe: { state: {}, tables: [], resultNodeId: 'sql-result' },
  })) };
  const resources = { handoffContext: vi.fn(async () => ({
    organizationId: 'o1', datasetId: 'd1', canPublish: true,
  })) };
  const controller = new AnalysesController({} as any, analyses as any, resources as any, handoff, {} as any);
  const { url } = await controller.vistraceHandoff('o1', 'd1', 'an-1', {
    id: 'u1', email: 'user@example.test', fullName: 'User', tokenVersion: 0, isSysadmin: false, mustChangePassword: false,
  });
  const payload = handoff.consume(new URL(url).searchParams.get('handoff')!);
  expect(payload?.ibero).toMatchObject({
    analysisId: 'an-1', analysisEditVersion: 3,
  });
  expect(payload?.canvas?.resultNodeId).toBe('sql-result');
});
