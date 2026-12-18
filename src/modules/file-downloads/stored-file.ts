import { NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

/** A file kept in `storage/` (a resource or an analysis result), ready to send. */
export interface StoredFile {
  path: string;
  filename: string;
  size: number;
}

/**
 * Checks that a stored file is there and reads its size, before any header is sent: a missing
 * file is a JSON 404 with `code`, not a response cut half way.
 */
export async function storedFile(
  path: string,
  filename: string,
  missing: { code: string; message: string },
): Promise<StoredFile> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new NotFoundException(missing);
  return { path, filename: safeFilename(filename), size: info.size };
}

/** A name for `Content-Disposition`: slashes would make the browser keep only the last part. */
export function safeFilename(filename: string): string {
  const name = filename.replace(/[/\\]+/g, '-').trim();
  return name || 'archivo';
}

/**
 * `Content-Disposition` for a download, as RFC 6266 asks: an ASCII `filename` for any client, plus
 * `filename*` in UTF-8 when the name has anything else (accents, «·», quotes). Express's
 * `res.attachment` sends Latin-1 names as raw Latin-1 bytes, which browsers do not read alike.
 */
export function attachmentHeader(filename: string): string {
  const ascii = filename
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]|["\\]/g, '_');
  if (ascii === filename) return `attachment; filename="${ascii}"`;
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Sends a stored file as an attachment, with its size. */
export function sendStoredFile(res: Response, file: StoredFile): void {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', attachmentHeader(file.filename));
  res.setHeader('Content-Length', String(file.size));
  // A stream that fails half way can only cut the response: the headers are already sent.
  pipeline(createReadStream(file.path), res).catch((err: Error) => {
    if (!res.headersSent) res.status(500).end();
    else res.destroy(err);
  });
}
