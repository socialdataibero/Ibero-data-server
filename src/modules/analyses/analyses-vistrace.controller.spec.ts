import { AnalysesVistraceController } from './analyses-vistrace.controller.js';
import { ConflictException } from '@nestjs/common';

describe('AnalysesVistraceController.update', () => {
  it('moves the analysis edit version so stale Ibero pages get 409', async () => {
    const service = { updateFromVistrace: vi.fn(async () => ({ id: 'an-1' })) };
    const editVersions = { claim: vi.fn(async () => 2) };
    const controller = new AnalysesVistraceController(service as any, editVersions as any);

    await controller.update('d1', 'an-1', {} as any, undefined);

    expect(editVersions.claim).toHaveBeenCalledWith('analyses', 'an-1', undefined, { column: 'datasetId', value: 'd1' });
    expect(service.updateFromVistrace).toHaveBeenCalled();
  });

  it('checks the version opened in vistrace before updating the analysis', async () => {
    const service = { updateFromVistrace: vi.fn() };
    const editVersions = { claim: vi.fn(async (_table, _id, expected) => {
      if (expected === 3) throw new ConflictException({ code: 'stale_edit' });
      return 5;
    }) };
    const controller = new AnalysesVistraceController(service as any, editVersions as any);

    await expect(controller.update('d1', 'an-1', {} as any, undefined, '"3"')).rejects.toMatchObject({
      response: { code: 'stale_edit' },
    });
    expect(service.updateFromVistrace).not.toHaveBeenCalled();
  });
});
