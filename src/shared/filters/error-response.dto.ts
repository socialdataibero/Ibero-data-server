/**
 * The body of every error response, as HttpExceptionFilter writes it. Only for the OpenAPI
 * description: the filter builds the object itself.
 */
export class ErrorResponse {
  /** The HTTP status, repeated. */
  statusCode: number;

  /** Stable snake_case identifier. Clients branch on it; README.md lists each route's codes. */
  code: string;

  /** Human-readable, always in English, for developers and logs. Do not parse it. */
  message: string;

  /** Only with `code: "validation_error"`: one message per violation, each starting with the field name. */
  details?: string[];

  /** Only on DuckDB failures in analyses and queries: what went wrong, such as `unknown_column` or `out_of_memory`. */
  reason?: string;

  /** Values a client needs to build its own message (names, line numbers, limits). Each code documents its own. */
  params?: Record<string, unknown>;
}
