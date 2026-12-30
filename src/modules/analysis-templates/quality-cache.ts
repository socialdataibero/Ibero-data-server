import type { ColumnQuality } from '../harmonizer/column-quality.js';

/**
 * The counts already made, by resource and edition, in memory. They never go stale: the file of a
 * resource and its metadata are written once. The least recently used file leaves first.
 */
export class QualityCache {
  private readonly files = new Map<string, Map<string, ColumnQuality>>();

  constructor(private readonly maxFiles = 200) {}

  get(resourceId: string, edition: string | undefined): ReadonlyMap<string, ColumnQuality> {
    const key = keyOf(resourceId, edition);
    const found = this.files.get(key);
    if (!found) return new Map();
    this.files.delete(key);
    this.files.set(key, found);
    return found;
  }

  add(resourceId: string, edition: string | undefined, columns: ColumnQuality[]): void {
    const key = keyOf(resourceId, edition);
    const known = this.files.get(key) ?? new Map<string, ColumnQuality>();
    for (const column of columns) known.set(column.column, column);
    this.files.delete(key);
    this.files.set(key, known);
    if (this.files.size > this.maxFiles) this.files.delete(this.files.keys().next().value!);
  }
}

const keyOf = (resourceId: string, edition: string | undefined) => JSON.stringify([resourceId, edition ?? null]);
