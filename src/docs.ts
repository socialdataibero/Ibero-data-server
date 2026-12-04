import type { INestApplication, Type } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { ApiBearerAuth, ApiDefaultResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { DownloadTokenGuard } from './modules/handoff/download-token.guard.js';
import { PublishTokenGuard } from './modules/handoff/publish-token.guard.js';
import { tusPaths } from './modules/harmonizer/import/tus.openapi.js';
import { ErrorResponse } from './shared/filters/error-response.dto.js';
import { JwtAuthGuard } from './shared/guards/jwt-auth.guard.js';

/** Security scheme names. All three are `Authorization: Bearer <JWT>`; they differ in who issues the token. */
export const SESSION = 'session';
export const DOWNLOAD = 'download';
export const PUBLISH = 'publish';

/**
 * Serves the OpenAPI description at /docs (interactive page) and /docs/json.
 * Off unless API_DOCS_ENABLED=true: the page lists every route, so it is opt-in.
 * Request schemas come from the @nestjs/swagger compiler plugin (nest-cli.json), which only
 * runs under `nest build` / `nest start`.
 */
export function setupDocs(app: INestApplication): void {
  if (process.env.API_DOCS_ENABLED !== 'true') return;
  SwaggerModule.setup('docs', app, buildDocument(app), { jsonDocumentUrl: 'docs/json' });
}

export function buildDocument(app: INestApplication) {
  describeRoutes(app.get(ModulesContainer));
  const config = new DocumentBuilder()
    .setTitle('Ibero Data API')
    .setDescription(
      'Every error has the body `ErrorResponse`. Business rules and the error codes of each ' +
        'route: README.md.',
    )
    .setVersion('1')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Session token from `POST /auth/login`.' },
      SESSION,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Download token from the vistrace handoff. Download routes also take a session token.',
      },
      DOWNLOAD,
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Publish token from the vistrace handoff (ADMIN/EDITOR only), bound to one dataset.',
      },
      PUBLISH,
    )
    .build();
  const document = SwaggerModule.createDocument(app, config, { extraModels: [ErrorResponse] });
  Object.assign(document.paths, tusPaths(ErrorResponse.name));
  return document;
}

/**
 * The security schemes a route accepts (any one of them), from the guards that run on it, so
 * the description cannot drift from the guards. Unknown guards (roles, rate limits) add nothing.
 */
export function securityOf(guards: readonly unknown[]): string[] {
  const has = (guard: Type) =>
    guards.some((g) => g === guard || (typeof g === 'object' && g?.constructor === guard));
  if (has(PublishTokenGuard)) return [PUBLISH];
  if (has(DownloadTokenGuard)) return [DOWNLOAD, SESSION];
  if (has(JwtAuthGuard)) return [SESSION];
  return [];
}

/** Handlers already described: the decorators append, so describing one twice would repeat it. */
const described = new WeakSet<object>();

/** Adds, to every route of every controller, its security and the shared error response. */
function describeRoutes(modules: ModulesContainer): void {
  for (const module of modules.values()) {
    for (const { metatype } of module.controllers.values()) {
      if (typeof metatype !== 'function') continue;
      const classGuards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, metatype) ?? [];
      const proto = metatype.prototype as Record<string, unknown>;
      for (const key of Object.getOwnPropertyNames(proto)) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, key);
        if (!descriptor || key === 'constructor' || typeof descriptor.value !== 'function') continue;
        const handler: object = descriptor.value;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        if (described.has(handler)) continue;
        described.add(handler);
        const guards = [...classGuards, ...(Reflect.getMetadata(GUARDS_METADATA, handler) ?? [])];
        for (const scheme of securityOf(guards)) ApiBearerAuth(scheme)(proto, key, descriptor);
        ApiDefaultResponse({ description: 'Error.', type: ErrorResponse })(proto, key, descriptor);
      }
    }
  }
}
