import { BadRequestException } from '@nestjs/common';
import { qualitySql, readQuality, type ColumnQuality, type QualityColumn } from '../harmonizer/column-quality.js';
import type { SourceMetadata, SourceMetadataEdition } from '../harmonizer/source-metadata.js';
import { chooseEdition, editionRowFilter } from './template-metadata.js';

/**
 * Reads the file using its own metadata snapshot, including edition-specific code declarations.
 * `only` names the columns to count; without it, all of them.
 */
export async function resourceQuality(
  metadata: SourceMetadata | null,
  schema: { name: string }[],
  editionId: string | undefined,
  execute: (queries: string[]) => Promise<unknown[][][]>,
  only?: ReadonlySet<string>,
): Promise<ColumnQuality[]> {
  const all = metadata?.editions ?? [];
  const scopes = metadata
    ? all.map((edition) => ({ edition, filter: editionRowFilter(metadata, edition) }))
    : [];
  let selected: { edition: SourceMetadataEdition | null; filter: string | null }[];
  if (metadata && editionId) {
    const edition = chooseEdition(metadata, editionId, false)!;
    const scope = scopes.find((s) => s.edition.id === edition.id)!;
    if (all.length > 1 && !scope.filter) {
      throw new BadRequestException({
        code: 'resource_quality_edition_unavailable',
        message: 'This resource does not identify the rows of this edition.',
      });
    }
    selected = [scope];
  } else {
    selected = scopes.length > 0 && (scopes.length === 1 || scopes.every((s) => s.filter))
      ? scopes
      : [{ edition: null, filter: null }];
  }

  const wanted = ({ name }: { name: string }) => !only || only.has(name);
  const columnsFor = (edition: SourceMetadataEdition | null): QualityColumn[] =>
    metadata?.columns.length
      ? metadata.columns.filter(wanted).map((column) => {
          const counts = column.missingCount;
          const collapsedCount = counts
            ? edition
              ? counts[edition.id] ?? 0
              : Object.values(counts).reduce((sum, count) => sum + count, 0)
            : column.missingCodesAreNull && column.missingCodes?.length ? null : undefined;
          return {
            name: column.name,
            fileColumn: column.name,
            missingCodes: column.missingCodesAreNull
              ? []
              : edition?.missingCodes?.[column.name] ?? column.missingCodes ?? [],
            collapsedCount,
          };
        })
      : schema.filter(wanted).map(({ name }) => ({ name, fileColumn: name, missingCodes: [] }));

  const plans = selected.map(({ edition, filter }) => ({ columns: columnsFor(edition), filter }));
  if (plans[0].columns.length === 0) return [];
  const answers = await execute(plans.map(({ columns, filter }) => qualitySql(columns, filter)));
  const byEdition = plans.map(({ columns }, i) => readQuality(columns, answers[i][0]));
  const add = (a: number | null, b: number | null) => a === null || b === null ? null : a + b;
  return byEdition.reduce((total, columns) => total.map((column, i) => ({
    column: column.column,
    valid: column.valid + columns[i].valid,
    unspecified: add(column.unspecified, columns[i].unspecified),
    notApplicable: add(column.notApplicable, columns[i].notApplicable),
  })));
}
