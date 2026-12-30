import {
  BadRequestException,
  HttpException,
  Inject,
  RequestTimeoutException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { DuckDBConnection, DuckDBInstance } from '@duckdb/node-api';
import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { finished, pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { describeDuckDbError } from './duckdb-error.js';
import { requestCancelled, type QueryGate } from './query-gate.js';
import './duckdb-text.js';
import { assertReadOnlySelect } from './sql-sanitizer.js';
import { buildRecipeSql, quoteIdent, type Recipe } from './recipe.js';

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
}

export interface ColumnInfo {
  name: string;
  type: string;
}

/** Tipos que `writeRowsToParquet` sabe escribir. */
export type ParquetColumnType = 'VARCHAR' | 'BIGINT' | 'DOUBLE';

export interface NamedSource {
  alias: string;
  path: string;
}

const MAX_ROWS = 10_000;

function escapeSqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function stripTrailingSemicolon(sql: string): string {
  const trimmed = sql.trim();
  return trimmed.endsWith(';') ? trimmed.slice(0, -1) : trimmed;
}

const logger = new Logger('AnalysisService');

function safeDuckDbError(
  err: unknown,
  paths: string[],
  code = 'query_execution_failed',
): HttpException {
  if (err instanceof HttpException) return err;
  let message = err instanceof Error ? err.message : 'Unknown DuckDB error.';
  for (const path of paths) {
    message = message.split(path).join('<file>');
  }
  logger.warn(`${code}: ${message}`);
  if (/^INTERRUPT\b/i.test(message)) {
    // QueryGate's timeout fired: the query was too heavy, not wrong.
    return new RequestTimeoutException({
      code: 'query_timeout',
      message: 'The query took too long and was stopped. Try filtering the data or using fewer columns.',
    });
  }
  return new BadRequestException({ code, ...describeDuckDbError(message) });
}

/**
 * Options for every DuckDB this service opens (`memory_limit`, `threads`, `temp_directory`).
 * The API provides its `API_DUCKDB_*` settings (`ApiDuckDbModule`) and the worker its
 * `DUCKDB_*` ones (worker.module.ts). Without them (unit tests), DuckDB's defaults apply.
 */
export const ANALYSIS_DUCKDB_OPTIONS = Symbol('ANALYSIS_DUCKDB_OPTIONS');

/** Only the API provides it (ApiDuckDbModule): worker jobs are long by design and BullMQ caps them. */
export const ANALYSIS_QUERY_GATE = Symbol('ANALYSIS_QUERY_GATE');

@Injectable()
export class AnalysisService {
  constructor(
    @Optional()
    @Inject(ANALYSIS_DUCKDB_OPTIONS)
    private readonly duckdbOptions?: Record<string, string>,
    @Optional()
    @Inject(ANALYSIS_QUERY_GATE)
    private readonly gate?: QueryGate,
  ) {}

  /**
   * A fresh in-memory DuckDB. With a `temp_directory`, it gets its own folder inside it: two
   * DuckDBs spilling to disk in the same folder at once overwrite each other's files ("Could
   * not read enough bytes from file …duckdb_temp_storage…"). `close` closes it and deletes
   * that folder. When `signal` aborts, it leaves the line or the running query is interrupted.
   */
  private async openInstance(signal?: AbortSignal): Promise<{
    connection: DuckDBConnection;
    close(): Promise<void>;
  }> {
    const release = this.gate ? await this.gate.acquire(signal) : () => undefined;
    let instance: DuckDBInstance | undefined;
    let connection: DuckDBConnection | undefined;
    let timer: NodeJS.Timeout | undefined;
    let tempDirectory: string | null = null;
    let interrupting: NodeJS.Timeout | undefined;
    const cancel = () => {
      connection?.interrupt();
      // An interrupt that lands just before a query starts is lost: insist until it closes.
      interrupting ??= setInterval(() => connection?.interrupt(), 100);
    };
    const close = async () => {
      clearTimeout(timer);
      clearInterval(interrupting);
      signal?.removeEventListener('abort', cancel);
      try {
        connection?.closeSync();
      } finally {
        try {
          instance?.closeSync();
          if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
        } finally {
          release();
        }
      }
    };
    try {
      const base = this.duckdbOptions?.temp_directory;
      if (base) tempDirectory = join(base, randomUUID());
      instance = await DuckDBInstance.create(':memory:', {
        ...this.duckdbOptions,
        ...(tempDirectory ? { temp_directory: tempDirectory } : {}),
      });
      const opened = await instance.connect();
      connection = opened;
      if (signal?.aborted) throw requestCancelled();
      signal?.addEventListener('abort', cancel, { once: true });
      const timeoutMs = this.gate?.limits.queryTimeoutMs;
      if (timeoutMs) timer = setTimeout(() => opened.interrupt(), timeoutMs);
      return { connection, close };
    } catch (err) {
      await close();
      throw err;
    }
  }

  private async withViews<T>(
    sources: NamedSource[],
    fn: (connection: DuckDBConnection) => Promise<T>,
  ): Promise<T> {
    const { connection, close } = await this.openInstance();
    try {
      for (const source of sources) {
        await connection.run(
          `CREATE OR REPLACE TEMP VIEW ${quoteIdent(source.alias)} AS SELECT * FROM read_parquet('${escapeSqlLiteral(source.path)}')`,
        );
      }
      return await fn(connection);
    } finally {
      await close();
    }
  }

  /** Column names of each view, so a join can skip the columns it would repeat. */
  private async columnsBySource(
    connection: DuckDBConnection,
    sources: NamedSource[],
  ): Promise<Record<string, string[]>> {
    const result: Record<string, string[]> = {};
    for (const source of sources) {
      const reader = await connection.runAndReadAll(`DESCRIBE SELECT * FROM ${quoteIdent(source.alias)}`);
      result[source.alias] = reader.getRowObjectsJson().map((row: any) => String(row.column_name));
    }
    return result;
  }

  private withDataView<T>(
    parquetPath: string,
    fn: (connection: DuckDBConnection) => Promise<T>,
  ): Promise<T> {
    return this.withViews([{ alias: 'data', path: parquetPath }], fn);
  }

  async runQuery(parquetPath: string, sql: string): Promise<QueryResult> {
    assertReadOnlySelect(sql);
    try {
      return await this.withDataView(parquetPath, async (connection) => {
        // The keyword blacklist misses aliases like parquet_scan: let DuckDB itself refuse any
        // file but this one, and lock the setting so the query cannot turn it back on.
        await connection.run(`SET allowed_paths = ['${escapeSqlLiteral(parquetPath)}']`);
        await connection.run('SET enable_external_access = false');
        await connection.run('SET lock_configuration = true');
        const userSql = stripTrailingSemicolon(sql);
        const wrapped = `SELECT * FROM (${userSql}) AS _ibero_query LIMIT ${MAX_ROWS}`;
        const reader = await connection.runAndReadAll(wrapped);
        return {
          columns: reader.columnNames(),
          rows: reader.getRowObjectsJson() as Record<string, unknown>[],
        };
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw safeDuckDbError(err, [parquetPath]);
    }
  }

  /**
   * Runs SELECTs built by the server (never user SQL) over one Parquet, seen as the view `data`
   * with its columns plus `file_row_number` (the row's position in the file, from 0). All the
   * queries share one DuckDB. Returns the rows of each query, in order.
   */
  async runInternalQueries(
    parquetPath: string,
    queries: string[],
    /** SQL condition built by the server: the view `data` keeps only those rows. */
    where: string | null = null,
    /** Aborts when nobody waits for the answer: the query stops and frees its slot. */
    signal?: AbortSignal,
  ): Promise<unknown[][][]> {
    if (queries.length === 0) return [];
    const { connection, close } = await this.openInstance(signal);
    try {
      await connection.run(
        `CREATE TEMP VIEW data AS SELECT * FROM read_parquet('${escapeSqlLiteral(parquetPath)}', file_row_number = true)${where ? ` WHERE ${where}` : ''}`,
      );
      const out: unknown[][][] = [];
      for (const sql of queries) {
        if (signal?.aborted) throw requestCancelled();
        out.push((await connection.runAndReadAll(sql)).getRowsJson() as unknown[][]);
      }
      return out;
    } catch (err) {
      if (signal?.aborted) throw requestCancelled();
      throw safeDuckDbError(err, [parquetPath], 'parquet_read_failed');
    } finally {
      await close();
    }
  }

  /**
   * Runs one SELECT built by the server over one Parquet (the view `data`, as in
   * `runInternalQueries`) and yields its rows chunk by chunk, in result order, so a large result
   * never sits in memory whole.
   */
  async *streamInternalRows(
    parquetPath: string,
    sql: string,
  ): AsyncGenerator<unknown[][]> {
    const { connection, close } = await this.openInstance();
    try {
      await connection.run(
        `CREATE TEMP VIEW data AS SELECT * FROM read_parquet('${escapeSqlLiteral(parquetPath)}', file_row_number = true)`,
      );
      const result = await connection.stream(sql);
      for await (const rows of result.yieldRowsJson()) {
        yield rows as unknown[][];
      }
    } catch (err) {
      throw safeDuckDbError(err, [parquetPath], 'parquet_read_failed');
    } finally {
      await close();
    }
  }

  /**
   * Writes the rows of `parts` (SELECTs built by the server, all with the same columns), one
   * part after another, to a Parquet file. Each source is a view over one Parquet, with its
   * columns plus `file_row_number`. DuckDB streams the rows to the file, spilling to disk when
   * needed, so the result is never held in memory.
   *
   * A single SELECT keeps the order of its source, but `UNION ALL` does not keep the order of
   * its parts (it mixed a small edition into a large one). So, with several parts, each one is
   * written to its own file and the files are then read back in order, which DuckDB keeps.
   *
   * `kvMetadata` goes in the footer of the file as key-value pairs (`KV_METADATA`). It is written
   * by the COPY that writes `destPath`, in the same pass: a Parquet footer cannot be edited later
   * without rewriting the whole file.
   */
  async copyInternalQueryToParquet(
    sources: NamedSource[],
    parts: string[],
    destPath: string,
    kvMetadata: Record<string, string> = {},
  ): Promise<void> {
    const { connection, close } = await this.openInstance();
    const partPaths =
      parts.length > 1 ? parts.map((_, i) => `${destPath}.part${i}.parquet`) : [];
    const kv = Object.entries(kvMetadata).map(
      ([key, value]) => `'${escapeSqlLiteral(key)}': '${escapeSqlLiteral(value)}'`,
    );
    const options = (path: string) =>
      path === destPath && kv.length > 0
        ? `FORMAT PARQUET, KV_METADATA { ${kv.join(', ')} }`
        : 'FORMAT PARQUET';
    const copy = (sql: string, path: string) =>
      connection.run(`COPY (${sql}) TO '${escapeSqlLiteral(path)}' (${options(path)})`);
    try {
      for (const source of sources) {
        await connection.run(
          `CREATE TEMP VIEW ${quoteIdent(source.alias)} AS SELECT * FROM read_parquet('${escapeSqlLiteral(source.path)}', file_row_number = true)`,
        );
      }
      if (parts.length === 1) {
        await copy(parts[0], destPath);
      } else {
        for (const [i, sql] of parts.entries()) await copy(sql, partPaths[i]);
        const list = partPaths.map((p) => `'${escapeSqlLiteral(p)}'`).join(', ');
        await copy(`SELECT * FROM read_parquet([${list}])`, destPath);
      }
    } catch (err) {
      throw safeDuckDbError(
        err,
        [...sources.map((s) => s.path), destPath, ...partPaths],
        'parquet_write_failed',
      );
    } finally {
      await close();
      await Promise.all(partPaths.map((p) => rm(p, { force: true })));
    }
  }

  /**
   * Writes a text file: `prefix`, then the rows of `parts` one after another. Each part is a
   * SELECT built by the server with one VARCHAR column, a whole line without its line break
   * (for example a CSV line already quoted, see harmonized-export.ts). DuckDB writes each line as
   * it is plus `\n`, with no quoting of its own, so the rows never pass through JavaScript.
   * Sources are views as in `copyInternalQueryToParquet`.
   */
  async writeInternalLines(
    sources: NamedSource[],
    parts: string[],
    destPath: string,
    prefix: string,
  ): Promise<void> {
    const partPaths = parts.map((_, i) => `${destPath}.part${i}.txt`);
    const { connection, close } = await this.openInstance();
    try {
      for (const source of sources) {
        await connection.run(
          `CREATE TEMP VIEW ${quoteIdent(source.alias)} AS SELECT * FROM read_parquet('${escapeSqlLiteral(source.path)}', file_row_number = true)`,
        );
      }
      for (const [i, sql] of parts.entries()) {
        await connection.run(
          `COPY (${sql}) TO '${escapeSqlLiteral(partPaths[i])}' (FORMAT CSV, HEADER false, QUOTE '', ESCAPE '')`,
        );
      }
    } catch (err) {
      await Promise.all(partPaths.map((p) => rm(p, { force: true })));
      throw safeDuckDbError(
        err,
        [...sources.map((s) => s.path), destPath, ...partPaths],
        'csv_write_failed',
      );
    } finally {
      await close();
    }
    const out = createWriteStream(destPath);
    const done = finished(out);
    // Awaited below; this only keeps an early write error from being an unhandled rejection.
    done.catch(() => undefined);
    try {
      out.write(prefix);
      for (const part of partPaths) {
        await pipeline(createReadStream(part), out, { end: false });
      }
      out.end();
      await done;
    } catch (err) {
      out.destroy();
      throw err;
    } finally {
      await Promise.all(partPaths.map((p) => rm(p, { force: true })));
    }
  }

  async describeSchema(parquetPath: string): Promise<ColumnInfo[]> {
    try {
      return await this.withDataView(parquetPath, async (connection) => {
        const reader = await connection.runAndReadAll(
          'DESCRIBE SELECT * FROM data',
        );
        return reader.getRowObjectsJson().map((row: any) => ({
          name: String(row.column_name),
          type: String(row.column_type),
        }));
      });
    } catch (err) {
      throw safeDuckDbError(err, [parquetPath], 'schema_read_failed');
    }
  }

  /**
   * The key-value pairs of a Parquet file's footer (`KV_METADATA`), as text. DuckDB gives them
   * as BLOBs; they are decoded as UTF-8.
   */
  async readKvMetadata(parquetPath: string): Promise<Record<string, string>> {
    try {
      return await this.withViews([], async (connection) => {
        const reader = await connection.runAndReadAll(
          `SELECT decode(key) AS key, decode(value) AS value FROM parquet_kv_metadata('${escapeSqlLiteral(parquetPath)}')`,
        );
        return Object.fromEntries(
          reader.getRowObjects().map((row) => [String(row.key), String(row.value)]),
        );
      });
    } catch (err) {
      throw safeDuckDbError(err, [parquetPath], 'parquet_read_failed');
    }
  }

  async runRecipe(
    parquetPath: string,
    recipe: Recipe,
    limit: number | null,
    joinSources: NamedSource[] = [],
  ): Promise<QueryResult> {
    const sources = [{ alias: 'data', path: parquetPath }, ...joinSources];
    try {
      return await this.withViews(sources, async (connection) => {
        const columns = joinSources.length > 0 ? await this.columnsBySource(connection, sources) : undefined;
        const { sql, params } = buildRecipeSql(recipe, limit, columns);
        const prepared = await connection.prepare(sql);
        params.forEach((value, i) => {
          const idx = i + 1;
          if (typeof value === 'number') {
            Number.isInteger(value)
              ? prepared.bindInteger(idx, value)
              : prepared.bindDouble(idx, value);
          } else {
            prepared.bindVarchar(idx, String(value));
          }
        });
        const reader = await prepared.runAndReadAll();
        return {
          columns: reader.columnNames(),
          rows: reader.getRowObjectsJson() as Record<string, unknown>[],
        };
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw safeDuckDbError(
        err,
        sources.map((s) => s.path),
        'recipe_execution_failed',
      );
    }
  }

  /**
   * Vuelca filas en memoria a un Parquet (lo usa el armonizador). Las columnas son
   * VARCHAR salvo las que `types` declara numéricas: esas se convierten con CAST
   * sobre el texto recortado, así que el llamador debe validar antes los valores.
   * `null`/`undefined` se escriben como NULL.
   */
  async writeRowsToParquet(
    columns: string[],
    rows: Record<string, unknown>[],
    destPath: string,
    types: Record<string, ParquetColumnType> = {},
  ): Promise<void> {
    if (columns.length === 0) {
      throw new BadRequestException({
        code: 'parquet_columns_required',
        message: 'Cannot write a Parquet file without columns.',
      });
    }
    const { connection, close } = await this.openInstance();
    try {
      const columnDefs = columns
        .map((c) => `${quoteIdent(c)} VARCHAR`)
        .join(', ');
      await connection.run(`CREATE TABLE _ibero_rows (${columnDefs})`);

      const appender = await connection.createAppender('_ibero_rows');
      for (const row of rows) {
        for (const column of columns) {
          const value = row[column];
          if (value === undefined || value === null) appender.appendNull();
          else appender.appendVarchar(String(value));
        }
        appender.endRow();
      }
      appender.closeSync();

      const selectList = columns
        .map((c) => {
          const type = types[c] ?? 'VARCHAR';
          const col = quoteIdent(c);
          return type === 'VARCHAR'
            ? col
            : `CAST(TRIM(${col}) AS ${type}) AS ${col}`;
        })
        .join(', ');
      await connection.run(
        `COPY (SELECT ${selectList} FROM _ibero_rows) TO '${escapeSqlLiteral(destPath)}' (FORMAT PARQUET)`,
      );
    } catch (err) {
      throw safeDuckDbError(err, [destPath], 'parquet_write_failed');
    } finally {
      await close();
    }
  }

  /**
   * Valores distintos de cada columna (recortados) con su frecuencia, del más frecuente al
   * menos y, en un empate, en orden alfabético. Devuelve como mucho `limit` valores por
   * columna y avisa con `capped` si hay más. Las celdas vacías no son valores: se cuentan en
   * `empty`. Lo usa el armonizador para comparar los códigos de una variable entre ediciones.
   * `trimSql` recorta un valor en SQL (NULL → `''`); el armonizador pasa `jsTrimSql`, el mismo
   * recorte de sus vistas, recodificaciones y revisiones, para que `'\ufeff1'` cuente como `1`.
   */
  async columnValueCounts(
    parquetPath: string,
    columns: string[],
    limit: number,
    trimSql: (expr: string) => string,
  ): Promise<{ values: { value: string; count: number }[]; capped: boolean; empty: number }[]> {
    if (columns.length === 0) return [];
    const max = Math.max(Math.trunc(limit), 1);
    const trimmed = (c: string) => trimSql(quoteIdent(c));
    try {
      return await this.withDataView(parquetPath, async (connection) => {
        const empties = (
          await connection.runAndReadAll(
            `SELECT ${columns.map((c) => `count(*) FILTER (WHERE ${trimmed(c)} = '')::INTEGER`).join(', ')} FROM data`,
          )
        ).getRowsJson()[0] as number[];
        const out = [];
        for (const [i, column] of columns.entries()) {
          const rows = (
            await connection.runAndReadAll(
              `SELECT v, count(*)::INTEGER AS n FROM (SELECT ${trimmed(column)} AS v FROM data) WHERE v <> '' GROUP BY v ORDER BY n DESC, v LIMIT ${max + 1}`,
            )
          ).getRowsJson() as [string, number][];
          out.push({
            values: rows.slice(0, max).map(([value, count]) => ({ value, count: Number(count) })),
            capped: rows.length > max,
            empty: Number(empties[i]),
          });
        }
        return out;
      });
    } catch (err) {
      throw safeDuckDbError(err, [parquetPath], 'parquet_read_failed');
    }
  }

  async writeRecipeResult(
    parquetPath: string,
    recipe: Recipe,
    destPath: string,
    joinSources: NamedSource[] = [],
  ): Promise<void> {
    const sources = [{ alias: 'data', path: parquetPath }, ...joinSources];
    try {
      await this.withViews(sources, async (connection) => {
        const columns = joinSources.length > 0 ? await this.columnsBySource(connection, sources) : undefined;
        const { sql, params } = buildRecipeSql(recipe, null, columns);
        const prepared = await connection.prepare(
          `COPY (${sql}) TO '${escapeSqlLiteral(destPath)}' (FORMAT PARQUET)`,
        );
        params.forEach((value, i) => {
          const idx = i + 1;
          if (typeof value === 'number') {
            Number.isInteger(value)
              ? prepared.bindInteger(idx, value)
              : prepared.bindDouble(idx, value);
          } else {
            prepared.bindVarchar(idx, String(value));
          }
        });
        await prepared.run();
      });
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      throw safeDuckDbError(
        err,
        sources.map((s) => s.path),
        'recipe_execution_failed',
      );
    }
  }
}
