import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../modules/prisma/prisma.service.js';

/** Tables whose rows several people edit; each has an `editVersion` column. */
export type EditableTable = 'datasets' | 'analyses' | 'harmonizer_datasets' | 'harmonizer_canonical_variables';

/** The parent a row must belong to, so an id from another dataset/survey/org cannot be claimed. */
export type EditScope =
  | { column: 'organizationId' | 'datasetId' | 'surveyId'; value: string }
  | undefined;

/**
 * Optimistic concurrency for collaborative editing. Before saving, a controller claims the row:
 * with the version the client loaded (If-Match) the claim only succeeds if nobody saved since,
 * otherwise the client gets 409 `stale_edit` and its page keeps the draft. Without If-Match the
 * save goes through as before, but the version still moves so other open pages learn about it.
 */
@Injectable()
export class EditVersionService {
  constructor(private readonly prisma: PrismaService) {}

  /** Returns the new version. Atomic: two saves from the same version cannot both win. */
  async claim(
    table: EditableTable,
    id: string,
    expected: number | undefined,
    scope?: EditScope,
  ): Promise<number> {
    const scoped = scope ? ` AND "${scope.column}" = $3` : '';
    const params: unknown[] = scope ? [id, expected ?? null, scope.value] : [id, expected ?? null];
    // Table and column names come from the unions above, never from the request.
    const rows = await this.prisma.$queryRawUnsafe<{ editVersion: number }[]>(
      `UPDATE "${table}" SET "editVersion" = "editVersion" + 1
       WHERE id = $1 AND ($2::int IS NULL OR "editVersion" = $2::int)${scoped}
       RETURNING "editVersion"`,
      ...params,
    );
    if (rows.length === 1) return rows[0].editVersion;

    const current = await this.prisma.$queryRawUnsafe<{ editVersion: number }[]>(
      `SELECT "editVersion" FROM "${table}" WHERE id = $1${scope ? ` AND "${scope.column}" = $2` : ''}`,
      ...(scope ? [id, scope.value] : [id]),
    );
    if (current.length === 0) {
      throw new NotFoundException({ code: 'not_found', message: 'The item no longer exists.' });
    }
    throw new ConflictException({
      code: 'stale_edit',
      message: 'Someone else saved changes after you opened this page. Reload to see them before saving again.',
      params: { expected, current: current[0].editVersion },
    });
  }
}

/** Reads an If-Match header like `"3"`, `3` or `W/"3"`. Anything else means "no check". */
export function parseIfMatch(header: string | undefined): number | undefined {
  const match = /^(?:W\/)?"?(\d{1,9})"?$/.exec(header?.trim() ?? '');
  return match ? Number(match[1]) : undefined;
}
