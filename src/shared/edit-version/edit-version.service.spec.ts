import { ConflictException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../modules/prisma/prisma.service.js';
import { EditVersionService, parseIfMatch } from './edit-version.service.js';

function service(updated: number[] | [], current: number[] | []) {
  const queryRawUnsafe = vi
    .fn()
    .mockResolvedValueOnce(updated.map((v) => ({ editVersion: v })))
    .mockResolvedValueOnce(current.map((v) => ({ editVersion: v })));
  const prisma = { $queryRawUnsafe: queryRawUnsafe } as unknown as PrismaService;
  return { svc: new EditVersionService(prisma), queryRawUnsafe };
}

describe('EditVersionService', () => {
  it('claims the row when the version still matches and returns the new one', async () => {
    const { svc, queryRawUnsafe } = service([4], []);
    await expect(svc.claim('analyses', 'a-1', 3, { column: 'datasetId', value: 'ds-1' })).resolves.toBe(4);
    const [sql, ...params] = queryRawUnsafe.mock.calls[0];
    expect(sql).toContain('UPDATE "analyses"');
    expect(sql).toContain('AND "datasetId" = $3');
    expect(params).toEqual(['a-1', 3, 'ds-1']);
  });

  it('answers 409 stale_edit with both versions when someone saved first', async () => {
    const { svc } = service([], [5]);
    await expect(svc.claim('datasets', 'd-1', 3)).rejects.toMatchObject({
      response: { code: 'stale_edit', params: { expected: 3, current: 5 } },
    });
    await expect(service([], [5]).svc.claim('datasets', 'd-1', 3)).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers 404 when the row is gone or belongs to another parent', async () => {
    await expect(service([], []).svc.claim('harmonizer_datasets', 'x', 1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('without If-Match it still saves and moves the version (old clients keep working)', async () => {
    const { svc, queryRawUnsafe } = service([1], []);
    await expect(svc.claim('harmonizer_canonical_variables', 'v-1', undefined)).resolves.toBe(1);
    expect(queryRawUnsafe.mock.calls[0].slice(1)).toEqual(['v-1', null]);
  });
});

describe('parseIfMatch', () => {
  it.each([
    ['"3"', 3],
    ['3', 3],
    ['W/"12"', 12],
    [undefined, undefined],
    ['*', undefined],
    ['"abc"', undefined],
  ])('%s → %s', (header, expected) => {
    expect(parseIfMatch(header)).toBe(expected);
  });
});
