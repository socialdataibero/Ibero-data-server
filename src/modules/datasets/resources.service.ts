import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { access } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { OrgRole, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LocalStorageService } from '../storage/local-storage.service.js';
import { AnalysisService } from '../analysis/analysis.service.js';
import { ExportsService } from '../harmonizer/views/exports.service.js';
import type { AttachHarmonizedDto } from './dto/attach-harmonized.dto.js';
import {
  parseSourceMetadata,
  type SourceMetadata,
} from '../harmonizer/source-metadata.js';
import { storedFile, type StoredFile } from '../file-downloads/stored-file.js';

const PARQUET_MAGIC = Buffer.from('PAR1', 'ascii');

/**
 * A resource as the API answers it. `sizeBytes` is a BIGINT in the database (an attached harmonized
 * view can pass 2 GB) and a `bigint` in Prisma, which JSON cannot hold: it goes out as a number,
 * exact up to 2^53 bytes (8 PiB), like `HarmonizerImport.fileSize`.
 *
 * `sourceMetadata` always goes out: the metadata of its harmonized source with the properties this
 * version knows, or `null` for resources without it (uploaded files, older resources).
 */
export function toResourceResponse<
  T extends { sizeBytes: bigint; sourceMetadata?: unknown },
>(
  resource: T,
): Omit<T, 'sizeBytes' | 'sourceMetadata'> & {
  sizeBytes: number;
  sourceMetadata: SourceMetadata | null;
} {
  return {
    ...resource,
    sizeBytes: Number(resource.sizeBytes),
    sourceMetadata: parseSourceMetadata(resource.sourceMetadata),
  };
}

export function looksLikeParquet(buffer: Buffer): boolean {
  return (
    buffer.length > 8 &&
    buffer.subarray(0, 4).equals(PARQUET_MAGIC) &&
    buffer.subarray(-4).equals(PARQUET_MAGIC)
  );
}

@Injectable()
export class ResourcesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: LocalStorageService,
    private readonly analysisService: AnalysisService,
    private readonly harmonizerExports: ExportsService,
  ) {}

  async findAll(datasetId: string) {
    const resources = await this.prisma.resource.findMany({
      where: { datasetId },
      orderBy: { createdAt: 'desc' },
    });
    return resources.map(toResourceResponse);
  }

  async handoffContext(organizationId: string, datasetId: string, user: AuthenticatedUser) {
    const [dataset, membership] = await Promise.all([
      this.prisma.dataset.findFirst({
        where: { id: datasetId, organizationId },
        select: { title: true, organization: { select: { name: true } } },
      }),
      this.prisma.organizationMember.findUnique({
        where: { userId_organizationId: { userId: user.id, organizationId } },
        select: { role: true },
      }),
    ]);
    if (!dataset) {
      throw new NotFoundException({ code: 'dataset_not_found', message: 'Dataset not found.' });
    }
    return {
      organizationId,
      organizationName: dataset.organization.name,
      datasetId,
      datasetTitle: dataset.title,
      // Same roles as the publish endpoints; members may explore in vistrace but not save back.
      canPublish: user.isSysadmin || membership?.role === OrgRole.ADMIN || membership?.role === OrgRole.EDITOR,
    };
  }

  async findOne(datasetId: string, resourceId: string) {
    const resource = await this.prisma.resource.findFirst({ where: { id: resourceId, datasetId } });
    if (!resource) {
      throw new NotFoundException({ code: 'resource_not_found', message: 'Resource not found.' });
    }
    return resource;
  }

  /** Changes the name a resource is shown by; its file and `filename` stay. Blank takes it away. */
  async updateTitle(datasetId: string, resourceId: string, title: string | null) {
    await this.findOne(datasetId, resourceId);
    const resource = await this.prisma.resource.update({
      where: { id: resourceId },
      data: { title: title || null },
    });
    return toResourceResponse(resource);
  }

  /**
   * Whether the harmonizer changed after a resource was saved from it (`GET …/source-status`):
   * the signature of its view is computed again from the harmonizer and compared with the one in
   * its metadata (`origin.signature`). Resources without an origin (uploaded files, copies of
   * version 1) answer `{ linked: false, stale: false, reason: null }`; a survey or edition that no
   * longer exists, `{ linked: true, stale: true, reason: 'source_missing' }`.
   */
  async sourceStatus(datasetId: string, resourceId: string) {
    const resource = await this.findOne(datasetId, resourceId);
    const origin = parseSourceMetadata(resource.sourceMetadata)?.origin ?? null;
    if (!origin) return { linked: false, stale: false, reason: null };
    const now = await this.harmonizerExports.originSignature(
      origin.surveyId,
      origin.editionId,
      origin.variables,
    );
    if (now === null) return { linked: true, stale: true, reason: 'source_missing' };
    const stale = now !== origin.signature;
    return { linked: true, stale, reason: stale ? 'changed' : null };
  }

  async upload(datasetId: string, file: { originalname: string; buffer: Buffer; size: number }) {
    if (!file.originalname.toLowerCase().endsWith('.parquet')) {
      throw new BadRequestException({
        code: 'invalid_file_extension',
        message: 'Only .parquet files are accepted.',
      });
    }
    if (!looksLikeParquet(file.buffer)) {
      throw new BadRequestException({
        code: 'invalid_parquet_format',
        message: 'The file is not a valid Parquet file.',
      });
    }

    const storageKey = await this.storage.save(datasetId, file.originalname, file.buffer);
    return this.createStored(datasetId, file.originalname, file.size, storageKey);
  }

  /**
   * Saves a harmonized view (the Parquet of `GET /harmonizer/.../harmonized.parquet`) as a
   * resource of the dataset. The server writes it straight to storage: it never goes through
   * the browser, memory, or the 500 MB upload limit. Errors of the export come back as they are.
   * The resource keeps a copy of the source metadata of the export (`sourceMetadata`): later
   * changes to the editions or their mappings do not change it.
   */
  async attachHarmonized(datasetId: string, dto: AttachHarmonizedDto) {
    if (
      Boolean(dto.editionId) === Boolean(dto.surveyId) ||
      (dto.editionId && (dto.variables || dto.hidden))
    ) {
      throw new BadRequestException({
        code: 'harmonized_source_invalid',
        message: 'Send editionId, or surveyId with optional variables and hidden.',
      });
    }
    const file = dto.editionId
      ? await this.harmonizerExports.exportDataset(dto.editionId, 'parquet')
      : await this.harmonizerExports.exportSurvey(dto.surveyId!, 'parquet', dto.variables, {
          forResource: true,
          hidden: dto.hidden,
        });
    const size = file.size ?? (Buffer.isBuffer(file.body) ? file.body.length : 0);
    const body = Buffer.isBuffer(file.body) ? Readable.from([file.body]) : file.body;
    const storageKey = await this.storage.saveStream(datasetId, file.filename, body);
    try {
      return await this.createStored(datasetId, file.filename, size, storageKey, {
        title: dto.title || null,
        sourceMetadata: file.metadata ?? null,
      });
    } catch (err) {
      await this.storage.remove(storageKey);
      throw err;
    }
  }

  /** The resource of a Parquet already in storage, with its column schema when it can be read. */
  private async createStored(
    datasetId: string,
    filename: string,
    sizeBytes: number,
    storageKey: string,
    {
      title = null,
      sourceMetadata = null,
    }: { title?: string | null; sourceMetadata?: SourceMetadata | null } = {},
  ) {
    // Checked on write: what is stored must read back as the same object.
    const metadata = sourceMetadata === null ? null : parseSourceMetadata(sourceMetadata);
    if (sourceMetadata !== null && metadata === null) {
      throw new Error('Invalid source metadata for a harmonized resource.');
    }
    let columns: unknown = null;
    try {
      columns = await this.analysisService.describeSchema(this.storage.resolvePath(storageKey));
    } catch {
      columns = null;
    }

    const resource = await this.prisma.resource.create({
      data: {
        datasetId,
        title,
        filename,
        format: 'parquet',
        sizeBytes,
        storageKey,
        columns: columns as any,
        sourceMetadata: metadata === null ? Prisma.DbNull : (metadata as unknown as Prisma.InputJsonObject),
      },
    });
    return toResourceResponse(resource);
  }

  /** The stored file of a resource, checked to be there, to download it. */
  async storedFile(datasetId: string, resourceId: string): Promise<StoredFile> {
    const resource = await this.findOne(datasetId, resourceId);
    return storedFile(this.storage.resolvePath(resource.storageKey), resource.filename, {
      code: 'resource_file_missing',
      message: "This resource's file is no longer in storage (was it deleted manually?).",
    });
  }

  async resolveFilePath(datasetId: string, resourceId: string): Promise<string> {
    const resource = await this.findOne(datasetId, resourceId);
    const path = this.storage.resolvePath(resource.storageKey);
    try {
      await access(path);
    } catch {
      throw new NotFoundException({
        code: 'resource_file_missing',
        message: 'This resource\'s file is no longer in storage (was it deleted manually?).',
      });
    }
    return path;
  }
}
