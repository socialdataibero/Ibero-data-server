import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FILE_DOWNLOAD_TTL_MS,
  FileDownloadsService,
} from './file-downloads.service.js';

describe('FileDownloadsService', () => {
  let root: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'file-downloads-'));
    path = join(root, 'r.parquet');
    await writeFile(path, 'PAR1PAR1');
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const tokenOf = (url: string) => url.split('/').pop()!;

  it('gives a random link that works once', async () => {
    const service = new FileDownloadsService();
    const link = service.register({ path, filename: 'r.parquet', size: 8 }, 0);
    expect(link).toEqual({
      url: expect.stringMatching(/^\/downloads\/[\w-]{43}$/),
      filename: 'r.parquet',
      size: 8,
      expiresAt: new Date(FILE_DOWNLOAD_TTL_MS).toISOString(),
    });
    expect(
      service.register({ path, filename: 'r.parquet', size: 8 }).url,
    ).not.toBe(link.url);

    await expect(service.take(tokenOf(link.url))).resolves.toEqual({
      path,
      filename: 'r.parquet',
      size: 8,
    });
    await expect(service.take(tokenOf(link.url))).rejects.toMatchObject({
      response: { code: 'download_not_found' },
    });
    service.onApplicationShutdown();
  });

  it('stops working after 15 minutes', async () => {
    vi.useFakeTimers();
    try {
      const service = new FileDownloadsService();
      const { url } = service.register({
        path,
        filename: 'r.parquet',
        size: 8,
      });
      vi.advanceTimersByTime(FILE_DOWNLOAD_TTL_MS);
      await expect(service.take(tokenOf(url))).rejects.toMatchObject({
        response: { code: 'download_not_found' },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks the file again when the link is opened', async () => {
    const service = new FileDownloadsService();
    const { url } = service.register({ path, filename: 'r.parquet', size: 8 });
    await rm(path);
    await expect(service.take(tokenOf(url))).rejects.toMatchObject({
      status: 404,
      response: { code: 'download_not_found' },
    });
  });
});
