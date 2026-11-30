import { Global, Logger, Module } from '@nestjs/common';
import {
  API_DUCKDB_ENV,
  checkDuckDbSettings,
  duckDbOptions,
  duckDbSettings,
} from '../../worker/duckdb-settings.js';
import { ANALYSIS_DUCKDB_OPTIONS, ANALYSIS_QUERY_GATE } from './analysis.service.js';
import { QueryGate } from './query-gate.js';
import { queryGateLimits } from './query-gate-limits.js';

/**
 * DuckDB settings of the API process (`API_DUCKDB_MEMORY_LIMIT`, `API_DUCKDB_THREADS`,
 * `API_DUCKDB_TEMP_DIR`) for every query `AnalysisService` runs. Each query opens its own
 * DuckDB, so the memory limit applies to each query: one large query spills to disk instead of
 * taking the API's memory. A value DuckDB rejects stops the API at startup. The worker has
 * its own settings (worker.module.ts).
 */
@Global()
@Module({
  providers: [
    {
      provide: ANALYSIS_DUCKDB_OPTIONS,
      useFactory: async () => {
        const settings = duckDbSettings(process.env, API_DUCKDB_ENV);
        const applied = await checkDuckDbSettings(settings, API_DUCKDB_ENV);
        new Logger('ApiDuckDb').log(
          `DuckDB ${applied.version} for API queries: memory_limit ${applied.memoryLimit} per query, threads ${applied.threads}, temp_directory ${applied.tempDirectory}`,
        );
        return duckDbOptions(settings);
      },
    },
    {
      provide: ANALYSIS_QUERY_GATE,
      useFactory: () => {
        const limits = queryGateLimits(process.env);
        new Logger('ApiDuckDb').log(
          `Query gate: ${limits.maxConcurrent} at once, wait up to ${limits.queueTimeoutMs} ms, stop after ${limits.queryTimeoutMs} ms`,
        );
        if (process.env.API_DUCKDB_LOG_QUEUE_WAIT !== '1') return new QueryGate(limits);
        const logger = new Logger('QueryGate');
        return new QueryGate(limits, (outcome, waitMs) => {
          logger.log(`query_gate_wait ${outcome} ${waitMs.toFixed(3)}`);
        });
      },
    },
  ],
  exports: [ANALYSIS_DUCKDB_OPTIONS, ANALYSIS_QUERY_GATE],
})
export class ApiDuckDbModule {}
