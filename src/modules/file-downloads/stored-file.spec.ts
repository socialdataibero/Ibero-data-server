import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentHeader, safeFilename, storedFile } from './stored-file.js';

describe('attachmentHeader', () => {
  it('keeps a plain ASCII name as it is', () => {
    expect(attachmentHeader('censo_2020.parquet')).toBe(
      'attachment; filename="censo_2020.parquet"',
    );
  });

  it('adds the UTF-8 name when it has accents or other letters', () => {
    expect(attachmentHeader('Población · sexo.parquet')).toBe(
      'attachment; filename="Poblacion _ sexo.parquet"; ' +
        "filename*=UTF-8''Poblaci%C3%B3n%20%C2%B7%20sexo.parquet",
    );
  });

  it('never lets a quote or a backslash close the quoted name', () => {
    const header = attachmentHeader('a"b\\c.csv');
    expect(header).toContain('filename="a_b_c.csv"');
    expect(header).toContain("filename*=UTF-8''a%22b%5Cc.csv");
  });
});

describe('storedFile', () => {
  let root: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'stored-file-'));
    await writeFile(join(root, 'r.parquet'), 'PAR1PAR1');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  const missing = { code: 'resource_file_missing', message: 'gone' };

  it('reads the size and keeps slashes out of the name', async () => {
    await expect(
      storedFile(join(root, 'r.parquet'), 'a/b.parquet', missing),
    ).resolves.toEqual({
      path: join(root, 'r.parquet'),
      filename: 'a-b.parquet',
      size: 8,
    });
    expect(safeFilename(' / ')).toBe('-');
  });

  it('answers the given 404 when the file is not there, or is a folder', async () => {
    for (const path of [join(root, 'nope.parquet'), root]) {
      await expect(
        storedFile(path, 'x.parquet', missing),
      ).rejects.toMatchObject({
        status: 404,
        response: missing,
      });
    }
  });
});
