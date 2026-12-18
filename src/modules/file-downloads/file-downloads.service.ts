import {
  Injectable,
  NotFoundException,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { storedFile, type StoredFile } from './stored-file.js';

/** How long a download link waits to be opened. */
export const FILE_DOWNLOAD_TTL_MS = 15 * 60_000;

export interface FileDownloadLink {
  /** Path of the download, relative to the API: `GET` it without a session. */
  url: string;
  filename: string;
  size: number;
  expiresAt: string;
}

interface Entry {
  file: StoredFile;
  timer: NodeJS.Timeout;
}

const MISSING_AT_DOWNLOAD = {
  code: 'download_not_found',
  message:
    'This download link is not valid: the file is no longer there. Download it again.',
};

/**
 * Download links for stored files (resources and analysis results), as the harmonizer's direct
 * downloads do for the files it generates. A browser only saves a file as it arrives when it opens
 * a link, and a link cannot carry the session; so whoever may download asks for a link (with the
 * session) and the browser opens it (without). The token is random, works once and for
 * `FILE_DOWNLOAD_TTL_MS`. Only the path is kept: the file stays in storage, and is checked again
 * when the link is opened. Kept in memory: the API is one process.
 */
@Injectable()
export class FileDownloadsService implements OnApplicationShutdown {
  private readonly entries = new Map<string, Entry>();

  register(file: StoredFile, now = Date.now()): FileDownloadLink {
    const token = randomBytes(32).toString('base64url');
    const timer = setTimeout(
      () => this.entries.delete(token),
      FILE_DOWNLOAD_TTL_MS,
    );
    timer.unref();
    this.entries.set(token, { file, timer });
    return {
      url: `/downloads/${token}`,
      filename: file.filename,
      size: file.size,
      expiresAt: new Date(now + FILE_DOWNLOAD_TTL_MS).toISOString(),
    };
  }

  /** The file of a token, which stops working. Its size is read again: it may have changed. */
  async take(token: string): Promise<StoredFile> {
    const entry = this.entries.get(token);
    if (!entry) {
      throw new NotFoundException({
        code: 'download_not_found',
        message:
          'This download link is not valid: it expired or was already used. Download the file again.',
      });
    }
    clearTimeout(entry.timer);
    this.entries.delete(token);
    const { path, filename } = entry.file;
    return storedFile(path, filename, MISSING_AT_DOWNLOAD);
  }

  onApplicationShutdown(): void {
    for (const { timer } of this.entries.values()) clearTimeout(timer);
    this.entries.clear();
  }
}
